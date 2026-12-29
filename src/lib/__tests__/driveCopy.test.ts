import { expect, it, vi } from 'vitest'
import { CopySourceChanged, copyWork, readCopySource, restriction } from '../drive/driveCopy'
import { discoverWorkspace, type DriveFile } from '../drive/drive'
import { ConnectionLost, DriveBusy, DriveError, isPassing, MissingFile } from '../drive/driveErrors'
import { makeBreakdown, makeSegment } from '../breakdown/seed'
import { exportBreakdown } from '../breakdown/transfer'
import { FakeDrive } from './fakeDrive'
import { workKey } from '../drive/workStore'
import { workDb } from './fakeKv'
import { copy, resumeCopy } from './work'

vi.mock('../kv', () => import('./fakeKv'))
vi.stubGlobal('indexedDB', {})

/** A student's own workspace that can also read the teacher's files. */
async function setup(breakdown = makeBreakdown({
  title: 'Feedback', video: { kind: 'drive', id: 'clip', resourceKey: 'video-key' },
  patterns: [makeSegment({ title: 'Turn', notes: 'Step', timestamp: 0 }), makeSegment({ title: 'Untimed' })],
})) {
  const drive = new FakeDrive(crypto.randomUUID())
  const { signal } = new AbortController()
  const workspace = { ...await discoverWorkspace(drive, { getItem: () => null, setItem: vi.fn() }, signal), drive, signal }
  async function teacher(id: string, name: string, data: Blob, resourceKey: string) {
    const file = await drive.upload({ id, create: { parent: 'teacher', name }, data }, signal)
    Object.assign(file, { ownedByMe: false, shared: true, resourceKey, capabilities: { canCopy: true, canDownload: true } })
    return file
  }
  const clip = await teacher('clip', 'Class.mp4', new Blob(['recording'], { type: 'video/mp4' }), 'video-key')
  const doc = await teacher('doc', 'Feedback.breakdown',
    new Blob([JSON.stringify(exportBreakdown(breakdown))], { type: 'application/json' }), 'doc-key')
  const read = () => readCopySource(drive, { id: 'doc', resourceKey: 'doc-key' }, signal)
  const own = (folder: DriveFile) => drive.files.filter(file => file.parents?.includes(folder.id))
  return { drive, workspace, signal, breakdown, doc, clip, read, videos: () => own(workspace.videos), documents: () => own(workspace.breakdowns) }
}

it('reads the two sets of rights separately and never picks another choice', async () => {
  const { workspace, signal, read, doc, clip, drive, documents } = await setup()
  const allowed = async () => {
    const source = await read()
    return (['drive', 'reuse', 'copy', 'download', 'none'] as const).filter(action => !restriction(source, action))
  }
  expect(await allowed()).toEqual(['drive', 'reuse', 'copy', 'download', 'none'])
  clip.capabilities = { canDownload: true }
  expect(await allowed()).toEqual(['drive', 'reuse', 'download', 'none'])
  await expect(copy(workspace, await read(), 'copy', signal)).rejects.toThrow('copy this Video')
  clip.capabilities = {}
  expect(await allowed()).toEqual(['drive', 'none'])
  await expect(copy(workspace, await read(), 'reuse', signal)).rejects.toThrow('download this Video')
  clip.capabilities = { canCopy: true, canDownload: true }
  doc.capabilities = { canDownload: true }
  expect(await allowed()).toEqual(['reuse', 'copy', 'download', 'none'])
  await expect(copy(workspace, await read(), 'reuse', signal)).rejects.toThrow('copy this Breakdown')
  doc.capabilities = { canCopy: true, canDownload: true }
  clip.size = '250000001'
  expect(await allowed()).toEqual(['drive', 'reuse', 'none'])
  drive.getErrors.set('clip', new MissingFile('Gone'))
  expect(await allowed()).toEqual(['drive', 'none'])
  drive.getErrors.set('clip', new DriveError('Busy'))
  expect((await read()).problem).toMatch('Could not check')
  expect(documents()).toEqual([])
})

it('asks again when either file changed since the choice, but ignores a Video being left out', async () => {
  const { drive, workspace, signal, read, clip, documents } = await setup()
  let source = await read()
  await drive.upload({ id: 'clip', resourceKey: 'video-key', data: new Blob(['a much longer recording']) }, signal).catch(() => {})
  clip.size = '900'
  const failure = await copy(workspace, source, 'copy', signal).catch(error => error)
  expect(failure).toBeInstanceOf(CopySourceChanged)
  expect(failure.current.video.size).toBe('900')
  source = await read()
  drive.getErrors.set('clip', new MissingFile('Gone'))
  await expect(copy(workspace, source, 'reuse', signal)).rejects.toThrow('changed in Drive')
  expect(documents()).toEqual([])
  await copy(workspace, source, 'none', signal)
  expect(documents()).toHaveLength(1)

  // Also when the app goes on with an interrupted copy by itself.
  for (const changed of ['clip', 'doc'] as const) {
    const later = await setup()
    vi.spyOn(later.drive, 'upload').mockRejectedValueOnce(new Error('Lost'))
    await expect(copy(later.workspace, await later.read(), 'copy', later.signal), changed).rejects.toThrow('Lost')
    if (changed === 'clip') later.clip.size = '900'
    else {
      later.doc.capabilities!.canEdit = true
      const edited = { ...later.breakdown, description: 'Changed' }
      await later.drive.upload({ id: 'doc', resourceKey: 'doc-key', data: new Blob([JSON.stringify(exportBreakdown(edited))]) }, later.signal)
    }
    await expect(resumeCopy(later.workspace, 'doc'), changed).rejects.toThrow('changed in Drive')
    expect(later.documents(), changed).toEqual([])
  }
})

it('continues the same copy after a lost answer, never in another account', async () => {
  const first = await setup()
  // Both accounts open the same document.
  const second = await setup(first.breakdown)
  const source = await first.read()
  const upload = vi.spyOn(first.drive, 'upload').mockRejectedValueOnce(new Error('Lost'))
  await expect(copy(first.workspace, source, 'reuse', first.signal)).rejects.toThrow('Lost')
  const attempted = JSON.parse(await upload.mock.calls[0][0].data.text()).plans[0].id
  const { breakdown } = await copy(second.workspace, await second.read(), 'reuse', second.signal)
  const retried = await copy(first.workspace, source, 'reuse', first.signal)
  expect(breakdown.id).not.toBe(attempted)
  expect(retried.breakdown.id).toBe(attempted)
  expect(first.documents()).toHaveLength(1)
  expect(second.documents()).toHaveLength(1)

  // Records from before #121 have the date of the copy in `at`. Another one would make another document.
  const old = await setup()
  const { made: _, ...before } = await copyWork(old.workspace, await old.read(), 'none')
  before.at -= 60_000
  // It had come as far as sending the document.
  workDb.set(workKey(before), { ...before, revision: before.agreed })
  expect((await resumeCopy(old.workspace, 'doc')).breakdown).toMatchObject({ createdAt: before.at, updatedAt: before.at })

  // A Video that Drive did copy is used too, also after reconnecting.
  for (const cut of ['the user cancelled', 'the answer was lost']) {
    const { drive, workspace, signal, read, videos, documents } = await setup()
    const cancel = new AbortController()
    const copyFile = drive.copy.bind(drive)
    const spy = vi.spyOn(drive, 'copy').mockImplementationOnce(async (...args) => {
      const file = await copyFile(...args)
      if (cut === 'the answer was lost') throw new ConnectionLost()
      cancel.abort()
      return file
    })
    await expect(copy(workspace, await read(), 'copy', cancel.signal), cut).rejects.toThrow()
    expect(documents(), cut).toEqual([])
    const grant = new AbortController()
    const finished = await copy({ ...workspace, signal: grant.signal }, await read(), 'copy', signal)
    expect(spy, cut).toHaveBeenCalledTimes(1)
    expect(finished.breakdown.video, cut).toMatchObject({ id: videos()[0].id })
    expect([videos().length, documents().length], cut).toEqual([1, 1])
  }

  // The source's Video can't be read for a moment. That is no reason to give up, or to leave the Video out.
  for (const cause of [new ConnectionLost(), new DriveBusy('Busy')]) {
    const { drive, workspace, read, videos, documents } = await setup()
    vi.spyOn(drive, 'upload').mockRejectedValueOnce(new ConnectionLost())
    await expect(copy(workspace, await read(), 'copy')).rejects.toThrow()
    const seen = await read()
    drive.getErrors.set('clip', cause)
    // Right before writing, although it could be read a moment ago.
    expect(isPassing(await copy(workspace, seen, 'copy').catch(error => error)), cause.message).toBe(true)
    drive.getErrors.clear()
    // Only at the first look, which doesn't mean that the source changed since.
    const metadata = drive.metadata.bind(drive)
    let failed = false
    vi.spyOn(drive, 'metadata').mockImplementation(async ref => {
      if (ref.id !== 'clip' || failed) return metadata(ref)
      failed = true
      throw cause
    })
    expect(isPassing(await resumeCopy(workspace, 'doc').catch(error => error)), cause.message).toBe(true)
    const { breakdown } = await resumeCopy(workspace, 'doc')
    expect(breakdown.video, cause.message).toMatchObject({ id: videos()[0].id })
    expect([videos().length, documents().length], cause.message).toEqual([1, 1])
  }

  // An unfinished copy that others can see by now is named, and the next one is private.
  const shared = await setup()
  const send = shared.drive.upload.bind(shared.drive)
  vi.spyOn(shared.drive, 'upload').mockImplementation(async (...args) => {
    const file = await send(...args)
    if (args[0].create?.parent === shared.workspace.breakdowns.id && shared.documents().length === 1) throw new Error('Lost')
    return file
  })
  const save = async () => copy(shared.workspace, await shared.read(), 'copy', shared.signal)
  await expect(save()).rejects.toThrow('Video copy finished')
  shared.videos()[0].shared = true
  const failure = await save().catch(error => error)
  expect(failure.message).toMatch('shared')
  // The Breakdown that arrived is named too. Otherwise the next save adds a second one unnoticed.
  expect(failure.file.id).toBe(shared.documents()[0].id)
  const { breakdown: fresh } = await save()
  expect(shared.videos().find(file => fresh.video?.kind === 'drive' && file.id === fresh.video.id)?.shared).toBe(false)
})
