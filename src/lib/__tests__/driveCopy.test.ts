import { expect, it, vi } from 'vitest'
import { CopySourceChanged, copyToDrive, readCopySource, restriction } from '../driveCopy'
import { discoverWorkspace, DriveError, type DriveFile } from '../drive'
import { MissingFile } from '../fileTransfers'
import { makeBreakdown, makePattern } from '../seed'
import { exportBreakdown } from '../transfer'
import { FakeDrive } from './fakeDrive'

const report = vi.fn()

/** A student's own workspace that can also read the teacher's files. */
async function setup(breakdown = makeBreakdown({
  title: 'Feedback', video: { kind: 'drive', id: 'clip', resourceKey: 'video-key' },
  patterns: [makePattern({ title: 'Turn', notes: 'Step', timestamp: 0 }), makePattern({ title: 'Untimed' })],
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
  await expect(copyToDrive(workspace, await read(), 'copy', signal, report)).rejects.toThrow('copy this video')
  clip.capabilities = {}
  expect(await allowed()).toEqual(['drive', 'none'])
  await expect(copyToDrive(workspace, await read(), 'reuse', signal, report)).rejects.toThrow('download this video')
  clip.capabilities = { canCopy: true, canDownload: true }
  doc.capabilities = { canDownload: true }
  expect(await allowed()).toEqual(['reuse', 'copy', 'download', 'none'])
  await expect(copyToDrive(workspace, await read(), 'reuse', signal, report)).rejects.toThrow('copy this Breakdown')
  doc.capabilities = { canCopy: true, canDownload: true }
  clip.size = '250000001'
  expect(await allowed()).toEqual(['drive', 'reuse', 'none'])
  drive.getErrors.set('clip', new MissingFile('Gone'))
  expect(await allowed()).toEqual(['drive', 'none'])
  drive.getErrors.set('clip', new DriveError('Busy'))
  expect((await read()).problem).toMatch('Could not check')
  expect(documents()).toEqual([])
})

it('asks again when either file changed since the choice, but ignores a video being left out', async () => {
  const { drive, workspace, signal, read, clip, documents } = await setup()
  let source = await read()
  await drive.upload({ id: 'clip', resourceKey: 'video-key', data: new Blob(['a much longer recording']) }, signal).catch(() => {})
  clip.size = '900'
  const failure = await copyToDrive(workspace, source, 'copy', signal, report).catch(error => error)
  expect(failure).toBeInstanceOf(CopySourceChanged)
  expect(failure.current.video.size).toBe('900')
  source = await read()
  drive.getErrors.set('clip', new MissingFile('Gone'))
  await expect(copyToDrive(workspace, source, 'reuse', signal, report)).rejects.toThrow('changed in Drive')
  expect(documents()).toEqual([])
  await copyToDrive(workspace, source, 'none', signal, report)
  expect(documents()).toHaveLength(1)
})

it('continues the same copy after a lost answer, never in another account', async () => {
  const first = await setup()
  // Both accounts open the same document.
  const second = await setup(first.breakdown)
  const source = await first.read()
  const upload = vi.spyOn(first.drive, 'upload').mockRejectedValueOnce(new Error('Lost'))
  await expect(copyToDrive(first.workspace, source, 'reuse', first.signal, report)).rejects.toThrow('Lost')
  const attempted = JSON.parse(await upload.mock.calls[0][0].data.text()).plans[0].id
  const { breakdown } = await copyToDrive(second.workspace, await second.read(), 'reuse', second.signal, report)
  const retried = await copyToDrive(first.workspace, source, 'reuse', first.signal, report)
  expect(breakdown.id).not.toBe(attempted)
  expect(retried.breakdown.id).toBe(attempted)
  expect(first.documents()).toHaveLength(1)
  expect(second.documents()).toHaveLength(1)

  // A video that was copied before the user cancelled is used too, also after reconnecting.
  const { drive, workspace, signal, read, videos, documents } = await setup()
  const cancel = new AbortController()
  const copy = drive.copy.bind(drive)
  const spy = vi.spyOn(drive, 'copy').mockImplementationOnce(async (...args) => {
    const file = await copy(...args)
    cancel.abort()
    return file
  })
  await expect(copyToDrive(workspace, await read(), 'copy', cancel.signal, report)).rejects.toThrow('video copy finished')
  expect(documents()).toEqual([])
  const grant = new AbortController()
  const finished = await copyToDrive({ ...workspace, signal: grant.signal }, await read(), 'copy', signal, report)
  expect(spy).toHaveBeenCalledTimes(1)
  expect(finished.breakdown.video).toMatchObject({ id: videos()[0].id })
  expect(documents()).toHaveLength(1)

  // An unfinished copy that others can see by now is named, and the next one is private.
  const shared = await setup()
  const send = shared.drive.upload.bind(shared.drive)
  vi.spyOn(shared.drive, 'upload').mockImplementation(async (...args) => {
    const file = await send(...args)
    if (args[0].create?.parent === shared.workspace.breakdowns.id && shared.documents().length === 1) throw new Error('Lost')
    return file
  })
  const save = async () => copyToDrive(shared.workspace, await shared.read(), 'copy', shared.signal, report)
  await expect(save()).rejects.toThrow('video copy finished')
  shared.videos()[0].shared = true
  const failure = await save().catch(error => error)
  expect(failure.message).toMatch('shared')
  // The Breakdown that arrived is named too. Otherwise the next save adds a second one unnoticed.
  expect(failure.file.id).toBe(shared.documents()[0].id)
  const { breakdown: fresh } = await save()
  expect(shared.videos().find(file => fresh.video?.kind === 'drive' && file.id === fresh.video.id)?.shared).toBe(false)
})
