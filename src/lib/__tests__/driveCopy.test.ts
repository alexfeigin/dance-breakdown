import { expect, it, vi } from 'vitest'
import { CopySourceChanged, copyToDrive, readCopySource, restriction } from '../driveCopy'
import { discoverWorkspace, DriveError, type DriveFile } from '../drive'
import { openDocument } from '../driveDocuments'
import { AccessLost } from '../driveResponse'
import { MissingFile } from '../fileTransfers'
import { makeBreakdown, makePattern } from '../seed'
import { exportBreakdown } from '../transfer'
import type { Breakdown } from '../types'
import { FakeDrive } from './fakeDrive'

const report = vi.fn()

/** A student's own workspace that can also read the teacher's files. */
async function setup(video: 'drive' | 'youtube' | 'none' = 'drive', shared?: Breakdown) {
  const drive = new FakeDrive(crypto.randomUUID())
  const controller = new AbortController()
  const { signal } = controller
  const workspace = { ...await discoverWorkspace(drive, { getItem: () => null, setItem: vi.fn() }, signal), drive, signal }
  const plan = shared ?? makeBreakdown({
    title: 'Feedback', description: 'Review', song: 'Song', bpm: 88, slug: 'feedback',
    video: video === 'drive' ? { kind: 'drive', id: 'clip', resourceKey: 'video-key' }
      : video === 'youtube' ? { kind: 'youtube', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', videoId: 'dQw4w9WgXcQ' } : null,
    patterns: [
      makePattern({ title: 'Turn', notes: 'Step', leaders: 'Left', followers: 'Right', timestamp: 0 }),
      makePattern({ title: 'Untimed' }),
    ],
  })
  async function teacher(id: string, name: string, data: Blob, resourceKey: string) {
    const file = await drive.upload({ id, create: { parent: 'teacher', name }, data }, signal)
    Object.assign(file, { ownedByMe: false, shared: true, resourceKey, capabilities: { canCopy: true, canDownload: true } })
    drive.grants.set(id, [{ id: 'student', type: 'user', role: 'reader' }])
    return file
  }
  const clip = await teacher('clip', 'Class.mp4', new Blob(['recording'], { type: 'video/mp4' }), 'video-key')
  const doc = await teacher('doc', 'Feedback.breakdown',
    new Blob([JSON.stringify(exportBreakdown(plan))], { type: 'application/json' }), 'doc-key')
  const before = structuredClone([doc, clip, [...drive.grants]])
  const text = await drive.contents.get('doc')!.text()
  const read = () => readCopySource(drive, { id: 'doc', resourceKey: 'doc-key' }, signal)
  async function unchanged() {
    expect([doc, clip, [...drive.grants]]).toEqual(before)
    expect(await drive.contents.get('doc')!.text()).toBe(text)
  }
  const own = (folder: DriveFile) => drive.files.filter(file => file.parents?.includes(folder.id))
  return { drive, workspace, controller, signal, plan, doc, clip, read, unchanged, videos: () => own(workspace.videos), documents: () => own(workspace.breakdowns) }
}

it('reuses a keyed recording by reference in an independent, private document', async () => {
  const { drive, workspace, signal, plan, read, unchanged, videos } = await setup()
  const copy = vi.spyOn(drive, 'copy')
  const { file } = await copyToDrive(workspace, await read(), 'reuse', signal, report)
  const saved = (await openDocument(drive, file, signal)).plan
  expect(saved).toMatchObject({ title: 'Feedback (copy)', description: 'Review', song: 'Song', bpm: 88, video: plan.video, slug: null })
  expect(saved.patterns.map(p => ({ ...p, id: '' }))).toEqual(plan.patterns.map(p => ({ ...p, id: '' })))
  const ids = [plan, ...plan.patterns].map(item => item.id)
  expect([saved, ...saved.patterns].some(item => ids.includes(item.id))).toBe(false)
  expect(file).toMatchObject({ parents: [workspace.breakdowns.id], shared: false, ownedByMe: true })
  expect(drive.grants.has(file.id)).toBe(false)
  expect(copy).not.toHaveBeenCalled()
  expect(videos()).toEqual([])
  await unchanged()
  saved.patterns[0].notes = 'Mine'
  await drive.upload({ id: file.id, data: new Blob([JSON.stringify(exportBreakdown(saved))]) }, signal)
  await unchanged()
})

it('duplicates the recording, even one this account already owns, and survives losing the source', async () => {
  const { drive, workspace, signal, read, clip, videos } = await setup()
  // Checksum reuse, as in an upload, would hand back the original here.
  Object.assign(clip, { ownedByMe: true, parents: [workspace.videos.id] })
  const { plan } = await copyToDrive(workspace, await read(), 'copy', signal, report)
  const video = videos().find(file => file.id !== 'clip')!
  expect(plan.video).toEqual({ kind: 'drive', id: video.id, resourceKey: undefined })
  expect(video).toMatchObject({ name: 'Class.mp4', shared: false, ownedByMe: true })
  drive.getErrors.set('clip', new MissingFile('Gone'))
  expect(await (await drive.download(video, signal)).text()).toBe('recording')
})

it('keeps a YouTube link, needs no choice without a video, and can leave a Drive video out', async () => {
  for (const [kind, video] of [['youtube', { kind: 'youtube' }], ['none', null], ['drive', null]] as const) {
    const { workspace, signal, read, plan: original } = await setup(kind)
    const { plan } = await copyToDrive(workspace, await read(), 'none', signal, report)
    if (video) expect(plan.video).toMatchObject(video)
    else expect(plan.video).toBeNull()
    expect(plan.patterns.map(p => p.timestamp)).toEqual(original.patterns.map(p => p.timestamp))
  }
})

it.each([
  ['the video response', 'copy', 'video', 'after'],
  ['the document response', 'copy', 'document', 'after'],
  ['the document upload', 'copy', 'document', 'before'],
  ['the document response while reusing', 'reuse', 'document', 'after'],
] as const)('continues the same copy after losing %s', async (_, choice, step, when) => {
  const { drive, workspace, signal, read, videos, documents, unchanged } = await setup()
  const method = step === 'video' ? 'copy' : 'upload'
  const real = (step === 'video' ? drive.copy : drive.upload).bind(drive) as (...args: unknown[]) => Promise<DriveFile>
  let failed = false
  vi.spyOn(drive, method).mockImplementation(async (...args: unknown[]) => {
    const target = args[0] as { data?: Blob }
    if (failed || (step === 'document' && target.data?.type !== 'application/json')) return real(...args)
    failed = true
    if (when === 'after') await real(...args)
    throw new Error('Connection lost')
  })
  const attempt = async () => copyToDrive(workspace, await read(), choice, signal, report)
  const failure = expect(attempt()).rejects
  if (choice === 'copy' && step === 'document') await failure.toThrow('video copy finished')
  else await failure.toThrow('Connection lost')
  const { plan, file } = await attempt()
  expect(videos()).toHaveLength(choice === 'copy' ? 1 : 0)
  expect(documents().map(item => item.id)).toEqual([file.id])
  if (choice === 'copy') expect(plan.video).toMatchObject({ id: videos()[0].id })
  await unchanged()
  // The first copy is confirmed, so asking again makes a separate one.
  await attempt()
  expect(documents()).toHaveLength(2)
  expect(videos()).toHaveLength(choice === 'copy' ? 2 : 0)
})

it('continues a cancelled copy, including after reconnecting', async () => {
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
  const { plan } = await copyToDrive({ ...workspace, signal: grant.signal }, await read(), 'copy', signal, report)
  expect(spy).toHaveBeenCalledTimes(1)
  expect(plan.video).toMatchObject({ id: videos()[0].id })
  grant.abort()
  await expect(copyToDrive({ ...workspace, signal: grant.signal }, await read(), 'copy', signal, report)).rejects.toThrow()
  expect(documents()).toHaveLength(1)
})

it('never continues one account’s copy in another account', async () => {
  const first = await setup()
  // Both accounts open the same document.
  const second = await setup('drive', first.plan)
  const source = await first.read()
  const upload = vi.spyOn(first.drive, 'upload').mockRejectedValueOnce(new Error('Lost'))
  await expect(copyToDrive(first.workspace, source, 'reuse', first.signal, report)).rejects.toThrow('Lost')
  const attempted = JSON.parse(await upload.mock.calls[0][0].data.text()).plans[0].id
  const { plan } = await copyToDrive(second.workspace, await second.read(), 'reuse', second.signal, report)
  const retried = await copyToDrive(first.workspace, source, 'reuse', first.signal, report)
  expect(plan.id).not.toBe(attempted)
  expect(retried.plan.id).toBe(attempted)
  expect(first.documents()).toHaveLength(1)
  expect(second.documents()).toHaveLength(1)
})

it('reports full storage and leaves no document behind', async () => {
  const { drive, workspace, signal, read, documents, unchanged } = await setup()
  vi.spyOn(drive, 'copy').mockRejectedValueOnce(new DriveError('Drive storage is full.'))
  await expect(copyToDrive(workspace, await read(), 'copy', signal, report)).rejects.toThrow('storage is full')
  expect(documents()).toEqual([])
  await unchanged()
})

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

it('refuses a shared destination before copying a recording', async () => {
  const { drive, workspace, signal, read, videos } = await setup()
  drive.files.find(file => file.id === workspace.breakdowns.id)!.shared = true
  await expect(copyToDrive(workspace, await read(), 'copy', signal, report)).rejects.toThrow('private, owned')
  expect(videos()).toEqual([])
})

/** The document reaches Drive but its response does not. */
function loseDocumentResponse(drive: FakeDrive, land = true) {
  const upload = drive.upload.bind(drive)
  let lost = false
  vi.spyOn(drive, 'upload').mockImplementation(async (...args) => {
    if (lost || args[0].data.type !== 'application/json') return upload(...args)
    lost = true
    if (land) await upload(...args)
    throw new Error('Connection lost')
  })
}
const planIds = async (drive: FakeDrive, files: DriveFile[]) =>
  Promise.all(files.map(async file => JSON.parse(await drive.contents.get(file.id)!.text()).plans[0].id as string))

it.each(['recording', 'choice', 'edited copy'] as const)(
  'accounts for a copy that landed unnoticed before starting another after a changed %s', async change => {
    const { drive, workspace, signal, read, clip, videos, documents } = await setup()
    loseDocumentResponse(drive)
    await expect(copyToDrive(workspace, await read(), 'copy', signal, report)).rejects.toThrow()
    const [landed] = documents()
    if (change === 'recording') {
      clip.capabilities!.canEdit = true
      await drive.upload({ id: 'clip', resourceKey: 'video-key', data: new Blob(['another recording'], { type: 'video/mp4' }) }, signal)
    } else if (change === 'edited copy') {
      const text = await drive.contents.get(landed.id)!.text()
      await drive.upload({ id: landed.id, data: new Blob([text.replace('"notes":"Step"', '"notes":"Mine"')], { type: 'application/json' }) }, signal)
    }
    const next = change === 'choice' ? 'reuse' : 'copy'
    await expect(copyToDrive(workspace, await read(), next, signal, report)).rejects.toThrow('earlier copy')
    expect(videos()).toHaveLength(1)
    expect(documents()).toHaveLength(1)
    // Now that the user knows, another copy is deliberate and shares no identity.
    await copyToDrive(workspace, await read(), next, signal, report)
    expect(documents()).toHaveLength(2)
    expect(new Set(await planIds(drive, documents())).size).toBe(2)
  })

it('starts over with new identities when the unfinished copy never landed and the source changed', async () => {
  const { drive, workspace, signal, read, documents } = await setup()
  loseDocumentResponse(drive, false)
  await expect(copyToDrive(workspace, await read(), 'reuse', signal, report)).rejects.toThrow('Connection lost')
  await copyToDrive(workspace, await read(), 'none', signal, report)
  expect(documents()).toHaveLength(1)
})

it('flags a document that became shared before its retry, then allows a new private copy', async () => {
  const { drive, workspace, signal, read, documents } = await setup()
  loseDocumentResponse(drive)
  await expect(copyToDrive(workspace, await read(), 'reuse', signal, report)).rejects.toThrow('Connection lost')
  documents()[0].shared = true
  await expect(copyToDrive(workspace, await read(), 'reuse', signal, report)).rejects.toThrow('shared')
  const { file } = await copyToDrive(workspace, await read(), 'reuse', signal, report)
  expect(file.shared).toBe(false)
  expect(new Set(await planIds(drive, documents())).size).toBe(2)
})

it.each([true, false])('flags a video copy that became shared before the retry (document landed: %s)', async landed => {
  const { drive, workspace, signal, read, videos, documents } = await setup()
  loseDocumentResponse(drive, landed)
  await expect(copyToDrive(workspace, await read(), 'copy', signal, report)).rejects.toThrow('video copy finished')
  const [first] = videos()
  first.shared = true
  const failure = await copyToDrive(workspace, await read(), 'copy', signal, report).catch(error => error)
  expect(failure.message).toMatch('shared')
  // The document that landed is named too. Otherwise the next save adds a second one unnoticed.
  if (landed) expect(failure.file.id).toBe(documents()[0].id)
  const { plan } = await copyToDrive(workspace, await read(), 'copy', signal, report)
  expect(plan.video).not.toMatchObject({ id: first.id })
  expect(videos().find(file => plan.video?.kind === 'drive' && file.id === plan.video.id)?.shared).toBe(false)
})

it.each([['document', 'copy'], ['document', 'reuse'], ['video', 'copy']] as const)(
  'makes a fresh copy after the %s of an unfinished one was trashed in Drive (retrying with %s)', async (trashed, next) => {
    const { drive, workspace, signal, read, videos, documents } = await setup()
    loseDocumentResponse(drive, trashed === 'document')
    await expect(copyToDrive(workspace, await read(), 'copy', signal, report)).rejects.toThrow('video copy finished')
    const [gone] = trashed === 'document' ? documents() : videos()
    gone.trashed = true
    const { file, plan } = await copyToDrive(workspace, await read(), next, signal, report)
    expect(documents().filter(item => !item.trashed).map(item => item.id)).toEqual([file.id])
    if (trashed === 'document') expect(new Set(await planIds(drive, documents())).size).toBe(2)
    else expect(plan.video).not.toMatchObject({ id: gone.id })
  })

it('names a landed copy whose own video was trashed', async () => {
  const { drive, workspace, signal, read, videos, documents } = await setup()
  loseDocumentResponse(drive)
  await expect(copyToDrive(workspace, await read(), 'copy', signal, report)).rejects.toThrow('video copy finished')
  videos()[0].trashed = true
  await expect(copyToDrive(workspace, await read(), 'copy', signal, report)).rejects.toThrow('earlier copy')
  expect(documents()).toHaveLength(1)
})

it('keeps an unfinished copy when Drive cannot say what became of it', async () => {
  const { drive, workspace, signal, read, documents } = await setup()
  loseDocumentResponse(drive)
  const source = await read()
  await expect(copyToDrive(workspace, source, 'reuse', signal, report)).rejects.toThrow('Connection lost')
  drive.getErrors.set(documents()[0].id, new AccessLost('Expired'))
  await expect(copyToDrive(workspace, source, 'reuse', signal, report)).rejects.toThrow('Expired')
  drive.getErrors.clear()
  expect((await copyToDrive(workspace, source, 'reuse', signal, report)).file.id).toBe(documents()[0].id)
  expect(documents()).toHaveLength(1)
})

it.each([true, false])('never repeats an identity after reconnecting to other workspace folders (document landed: %s)', async landed => {
  const { drive, workspace, signal, read, documents } = await setup()
  loseDocumentResponse(drive, landed)
  await expect(copyToDrive(workspace, await read(), 'reuse', signal, report)).rejects.toThrow('Connection lost')
  drive.files.find(file => file.id === workspace.breakdowns.id)!.name = 'Archive'
  const found = await discoverWorkspace(drive, { getItem: () => null, setItem: vi.fn() }, signal)
  const reconnected = { ...workspace, ...found }
  expect(reconnected.breakdowns.id).not.toBe(workspace.breakdowns.id)
  const uploads = vi.mocked(drive.upload).mock.calls.length
  if (landed) {
    const failure = await copyToDrive(reconnected, await read(), 'reuse', signal, report).catch(error => error)
    expect(failure.message).toMatch(/earlier copy.*another folder/)
    expect(failure.file.id).toBe(documents()[0].id)
    expect(drive.upload).toHaveBeenCalledTimes(uploads)
  }
  const { file } = await copyToDrive(reconnected, await read(), 'reuse', signal, report)
  expect(file.parents).toEqual([reconnected.breakdowns.id])
  const all = [...documents(), file]
  expect(new Set(await planIds(drive, all)).size).toBe(all.length)
})

it.each(['landed', 'missing', 'video response lost'] as const)('recovers when the copied video was edited (document %s)', async state => {
  const { drive, workspace, signal, read, videos, documents } = await setup()
  if (state === 'video response lost') {
    const copy = drive.copy.bind(drive)
    vi.spyOn(drive, 'copy').mockImplementationOnce(async (...args) => {
      await copy(...args)
      throw new Error('Connection lost')
    })
  } else loseDocumentResponse(drive, state === 'landed')
  await expect(copyToDrive(workspace, await read(), 'copy', signal, report)).rejects.toThrow()
  const [first] = videos()
  await drive.upload({ id: first.id, data: new Blob(['trimmed'], { type: 'video/mp4' }) }, signal)
  const failure = await copyToDrive(workspace, await read(), 'copy', signal, report).catch(error => error)
  expect(failure.message).toMatch(/video.*changed/)
  if (state === 'landed') expect(failure.file.id).toBe(documents()[0].id)
  const { plan } = await copyToDrive(workspace, await read(), 'copy', signal, report)
  expect(plan.video).not.toMatchObject({ id: first.id })
  expect(await drive.contents.get(first.id)!.text()).toBe('trimmed')
  expect(new Set(await planIds(drive, documents())).size).toBe(documents().length)
})

it.each([
  ['one', 'two', true], ['one', undefined, true], ['one', 'one', false],
] as const)('compares revision %s with %s when Drive gives no checksum', async (before, after, changed) => {
  const { workspace, signal, read, clip } = await setup()
  Object.assign(clip, { sha256Checksum: undefined, headRevisionId: before })
  const source = await read()
  clip.headRevisionId = after
  const saving = copyToDrive(workspace, source, 'reuse', signal, report)
  if (changed) await expect(saving).rejects.toBeInstanceOf(CopySourceChanged)
  else await saving
})

it.each(['document', 'video'] as const)('waits while Drive has no checksum for a landed %s', async kind => {
  const { drive, workspace, signal, read, videos, documents } = await setup()
  loseDocumentResponse(drive, kind === 'document')
  await expect(copyToDrive(workspace, await read(), 'copy', signal, report)).rejects.toThrow('video copy finished')
  const [landed] = kind === 'document' ? documents() : videos()
  const checksum = landed.sha256Checksum
  landed.sha256Checksum = undefined
  const files = drive.files.length
  for (let retry = 0; retry < 2; retry++) {
    await expect(copyToDrive(workspace, await read(), 'copy', signal, report)).rejects.toThrow('cannot confirm')
  }
  expect(drive.files).toHaveLength(files)
  landed.sha256Checksum = checksum
  const { file, plan } = await copyToDrive(workspace, await read(), 'copy', signal, report)
  expect(documents().map(item => item.id)).toEqual([file.id])
  expect(videos().map(item => item.id)).toEqual([plan.video?.kind === 'drive' && plan.video.id])
})

it('never copies a video that Drive has no checksum for', async () => {
  const { drive, workspace, signal, read, clip } = await setup()
  clip.sha256Checksum = undefined
  const copy = vi.spyOn(drive, 'copy')
  await expect(copyToDrive(workspace, await read(), 'copy', signal, report)).rejects.toThrow('cannot confirm')
  expect(copy).not.toHaveBeenCalled()
})

it.each([
  ['moved', true], ['moved', false], ['Videos folder replaced', true], ['Videos folder replaced', false],
] as const)('keeps a copied video that is no longer in Videos and says so (%s, document landed: %s)', async (how, landed) => {
  const { drive, workspace, signal, read, videos, documents } = await setup()
  loseDocumentResponse(drive, landed)
  await expect(copyToDrive(workspace, await read(), 'copy', signal, report)).rejects.toThrow('in your Videos folder')
  const [video] = videos()
  let target = workspace
  if (how === 'moved') video.parents = ['archive']
  else {
    drive.files.find(file => file.id === workspace.videos.id)!.name = 'Archive'
    target = { ...workspace, ...await discoverWorkspace(drive, { getItem: () => null, setItem: vi.fn() }, signal) }
    expect(target.videos.id).not.toBe(workspace.videos.id)
  }
  const parents = [...video.parents!]
  const copy = vi.spyOn(drive, 'copy')
  const saved = await copyToDrive(target, await read(), 'copy', signal, report)
  expect(saved.videoElsewhere).toBe(true)
  expect(saved.plan.video).toMatchObject({ id: video.id })
  expect(documents().map(file => file.id)).toEqual([saved.file.id])
  expect(copy).not.toHaveBeenCalled()
  expect(video.parents).toEqual(parents)
})

it('does not claim a moved video is in Videos when the document fails again', async () => {
  const { drive, workspace, signal, read, videos } = await setup()
  loseDocumentResponse(drive, false)
  await expect(copyToDrive(workspace, await read(), 'copy', signal, report)).rejects.toThrow('in your Videos folder')
  videos()[0].parents = ['archive']
  vi.mocked(drive.upload).mockRejectedValueOnce(new Error('Connection lost'))
  await expect(copyToDrive(workspace, await read(), 'copy', signal, report)).rejects.toThrow('in another folder')
})

it('reports a fresh video copy as being in Videos', async () => {
  const { workspace, signal, read } = await setup()
  expect((await copyToDrive(workspace, await read(), 'copy', signal, report)).videoElsewhere).toBe(false)
})
