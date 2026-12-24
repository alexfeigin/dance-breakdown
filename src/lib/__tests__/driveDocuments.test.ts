import { createDocumentCache } from '../../composables/documentCache'
import { expect, it, vi } from 'vitest'
import { discoverWorkspace, DriveError, googleDrive } from '../drive'
import { AccessLost, responseError } from '../driveResponse'
import { driveViewWriter } from '../driveViewCache'
import { DownloadDenied, MissingFile, TrashedFile } from '../fileTransfers'
import { downloadVideo } from '../driveVideo'
import { openDocument, readDocument, saveEdits, saveLocal } from '../driveDocuments'
import { makeBreakdown, makePattern } from '../seed'
import { exportBreakdown, parseImport } from '../transfer'
import { FakeDrive } from './fakeDrive'

const file = new File(['recording'], 'practice.mp4', { type: 'video/mp4' })
function sample() {
  return makeBreakdown({
    title: 'Practice', description: 'Review', song: 'Song', bpm: 88,
    video: { kind: 'local', fileName: file.name },
    patterns: [
      makePattern({ title: 'Free form', timestamp: 0, notes: 'Step', leaders: 'Lead', followers: 'Follow' }),
      makePattern({ title: 'Sugar push', timestamp: 3.5 }), makePattern({ title: 'Untimed' }),
    ],
  })
}
async function connect() {
  const drive = new FakeDrive(crypto.randomUUID())
  const controller = new AbortController()
  const signal = controller.signal
  const workspace = await discoverWorkspace(drive, { getItem: () => null, setItem: vi.fn() }, signal)
  return { ...workspace, drive, controller, signal }
}

it('opens a real export with stable IDs, independent video access and explicit metadata-only edits', async () => {
  const target = await connect()
  const { drive, signal } = target
  const plan = parseImport(exportBreakdown(sample())).breakdowns[0]
  const report = vi.fn()
  const { file: doc } = await saveLocal(target, plan, file, signal, report)
  expect(report).toHaveBeenCalledWith('Uploading video · 100%')
  const video = drive.files.find(item => item.parents?.includes(target.videos.id))!
  expect(doc.parents).toEqual([target.breakdowns.id])
  expect(doc.shared).toBe(false)
  expect(video.shared).toBe(false)
  const upload = vi.spyOn(drive, 'upload')
  const opened = await openDocument(drive, doc, signal)
  expect(opened.plan).toEqual({ ...plan, video: { kind: 'drive', id: video.id } })
  expect(await (await downloadVideo(target, video, signal, report)).data.text()).toBe('recording')
  expect(report).toHaveBeenCalledWith('Downloading video · 100%')
  video.capabilities!.canDownload = false
  await expect(downloadVideo(target, video, signal, report)).rejects.toThrow('denied')
  expect((await openDocument(drive, doc, signal)).plan).toEqual(opened.plan)
  doc.capabilities!.canEdit = false
  await expect(saveEdits(drive, doc, opened.plan, signal)).rejects.toThrow('denied')
  expect(upload).not.toHaveBeenCalled()
  doc.capabilities!.canEdit = true
  opened.plan.title = 'Edited'
  await saveEdits(drive, doc, opened.plan, signal)
  expect((await openDocument(drive, doc, signal)).plan).toEqual(opened.plan)
  expect(upload).toHaveBeenCalledTimes(1)
  expect(drive.contents.size).toBe(2)
})

it.each(['video', 'document', 'quota', 'cancel'])('retries after %s without duplicating an upload', async failure => {
  const target = await connect()
  const { drive, signal } = target
  const plan = sample()
  const controller = new AbortController()
  const upload = drive.upload.bind(drive)
  const spy = vi.spyOn(drive, 'upload').mockImplementation(async (...args) => {
    const video = args[0].data.type === file.type
    if (!video && failure === 'quota') throw new DriveError('Quota exceeded')
    const result = await upload(...args)
    if (video && failure === 'cancel') controller.abort()
    if (video ? failure === 'video' : failure === 'document') throw Error('Response lost')
    return result
  })
  await expect(saveLocal(target, plan, file, controller.signal, vi.fn())).rejects.toThrow()
  expect(drive.contents.size).toBe(failure === 'document' ? 2 : 1)
  spy.mockRestore()
  await saveLocal(target, plan, file, signal, vi.fn())
  expect(drive.contents.size).toBe(2)
  await saveLocal(target, sample(), file, signal, vi.fn())
  expect(drive.contents.size).toBe(3)
  expect(drive.files.filter(f => f.mimeType === file.type)).toHaveLength(1)
})

it('isolates retries by account, rejects unavailable files and refuses shared destinations', async () => {
  const first = await connect()
  const other = await connect()
  const plan = sample()
  await expect(saveLocal(first, plan, undefined, first.signal, vi.fn())).rejects.toThrow('Re-open')
  first.videos.shared = true
  await expect(saveLocal(first, plan, file, first.signal, vi.fn())).rejects.toThrow('private')
  expect(first.drive.contents.size).toBe(0)
  first.videos.shared = false
  await saveLocal(first, plan, file, first.signal, vi.fn())
  const { file: doc } = await saveLocal(other, plan, file, other.signal, vi.fn())
  const opened = await openDocument(other.drive, doc, other.signal)
  expect(opened.plan.video).toMatchObject({ id: expect.stringContaining(other.account.permissionId) })
})

it('accepts video-free and YouTube documents and rejects malformed annotations or references', () => {
  const plan = sample()
  const encode = (video: unknown) => JSON.stringify(exportBreakdown({ ...plan, video: video as typeof plan.video }))
  expect(readDocument(encode(null)).video).toBeNull()
  const youtube = { kind: 'youtube', url: 'https://www.youtube.com/watch?v=12345678901', videoId: '12345678901' }
  expect(readDocument(encode(youtube)).video).toEqual(youtube)
  for (const invalid of [plan.video, { kind: 'drive', id: '../bad' }, { kind: 'drive', id: 'ok', resourceKey: 1 },
    { ...youtube, url: 'javascript:bad' }]) expect(() => readDocument(encode(invalid))).toThrow('Damaged')
  const invalidDate = { ...plan, updatedAt: -1e30, video: null }
  expect(() => readDocument(JSON.stringify(exportBreakdown(invalidDate)))).toThrow('Damaged')
  plan.patterns[0].timestamp = -1
  expect(() => readDocument(encode(null))).toThrow('Damaged')
  expect(() => readDocument('{')).toThrow('Damaged')
})

it('uses each resource key for both metadata and media', async () => {
  const signal = new AbortController().signal
  const drive = googleDrive('fake', signal)
  const ref = { id: 'movie', resourceKey: 'key' }
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ ...ref, capabilities: { canDownload: true } }))
    .mockResolvedValueOnce(new Response('movie'))
  vi.stubGlobal('fetch', fetch)
  try {
    await downloadVideo({ drive, signal, account: { permissionId: 'owner' } }, ref, signal, vi.fn())
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(new URL(fetch.mock.calls[0][0]).searchParams.get('fields')).toContain('headRevisionId')
    for (const [, init] of fetch.mock.calls) expect(init.headers.get('X-Goog-Drive-Resource-Keys')).toBe('movie/key')
  } finally { vi.unstubAllGlobals() }
})

it('does not remove a reference when a video moves between upload and retry', async () => {
  const target = await connect()
  const { drive, signal } = target
  const plan = sample()
  const upload = drive.upload.bind(drive)
  const spy = vi.spyOn(drive, 'upload').mockImplementation(async (...args) => {
    if (args[0].data.type !== file.type) throw new DriveError('Quota exceeded')
    const result = await upload(...args)
    result.resourceKey = 'video-key'
    result.parents = ['elsewhere']
    return result
  })
  await expect(saveLocal(target, plan, file, signal, vi.fn())).rejects.toThrow('Quota')
  spy.mockRestore()
  const { file: doc } = await saveLocal(target, plan, file, signal, vi.fn())
  const { plan: opened } = await openDocument(drive, doc, signal)
  expect(opened.video).toMatchObject({ kind: 'drive', resourceKey: 'video-key' })
  expect(drive.contents.size).toBe(2)
})

it('stops a save when the grant expires and fails closed on uncertain acknowledgement', async () => {
  const target = await connect()
  const { drive } = target
  const attempt = new AbortController()
  const upload = drive.upload.bind(drive)
  vi.spyOn(drive, 'upload').mockImplementationOnce(async (...args) => ({
    ...await upload(...args), sha256Checksum: undefined,
  }))
  const plan = sample()
  await expect(saveLocal(target, plan, file, attempt.signal, vi.fn())).rejects.toThrow('confirm')
  expect(drive.contents.size).toBe(1)
  target.controller.abort()
  await expect(saveLocal(target, plan, file, attempt.signal, vi.fn())).rejects.toThrow()
  expect(drive.contents.size).toBe(1)
})

it('shares a pending preview, keeps a newer save, and after grant expiry only shows what it had', async () => {
  const target = await connect()
  const { drive, signal } = target
  const plan = makeBreakdown({ title: 'Initial' })
  const { file } = await saveLocal(target, plan, undefined, signal, vi.fn())
  target.files.push(file)
  const original = drive.contents.get(file.id)!
  let release!: (value: Blob) => void
  const delayed = new Promise<Blob>(resolve => { release = resolve })
  const download = vi.spyOn(drive, 'download').mockReturnValueOnce(delayed)
  const cache = createDocumentCache(target)
  try {
    const first = cache.read(file)
    expect(cache.read(file)).toBe(first)
    await vi.waitFor(() => expect(download).toHaveBeenCalledOnce())
    const edited = { ...plan, title: 'Later revision' }
    cache.remember(await saveEdits(drive, file, edited, signal), edited)
    release(original)
    await first
    expect(cache.preview(file.id)).toEqual(edited)
    expect(download).toHaveBeenCalledOnce()
  } finally {
    target.controller.abort()
  }
  // The tiles stay on screen, but nothing is read or remembered any more.
  expect(cache.preview(file.id)?.title).toBe('Later revision')
  cache.remember(file, makeBreakdown({ title: 'Too late' }))
  expect(cache.preview(file.id)?.title).toBe('Later revision')
  expect(() => cache.read(file)).toThrow()
})

it('cancels an in-flight Videos listing without ending the Drive grant or requesting the next page', async () => {
  const target = await connect()
  const attempt = new AbortController()
  const fetch = vi.fn(async (_url: string, init: RequestInit): Promise<Response> => {
    attempt.abort()
    init.signal?.throwIfAborted()
    return Response.json({ files: [], nextPageToken: fetch.mock.calls.length === 1 ? 'more' : undefined })
  })
  vi.stubGlobal('fetch', fetch)
  try {
    const adapter = googleDrive('fake', target.signal)
    target.drive.list = adapter.list
    await expect(saveLocal(target, sample(), file, attempt.signal, vi.fn())).rejects.toMatchObject({ name: 'AbortError' })
    expect(fetch).toHaveBeenCalledOnce()
    expect(fetch.mock.calls[0][1].signal?.aborted).toBe(true)
    expect(target.signal.aborted).toBe(false)
    expect(target.drive.contents.size).toBe(0)
  } finally { vi.unstubAllGlobals() }
})

it('keeps sweeping a root listing that a save replaced, and ignores listings it is not sweeping', async () => {
  vi.useFakeTimers()
  const target = await connect()
  try {
    const { signal } = target
    const { file: saved } = await saveLocal(target, makeBreakdown({ title: 'Saved later' }), undefined, signal, vi.fn())
    const { file: elsewhere } = await saveLocal(target, makeBreakdown({ title: 'Elsewhere' }), undefined, signal, vi.fn())
    const cache = createDocumentCache(target)
    cache.follow([], [elsewhere])
    cache.follow(target.files, [saved, ...target.files])
    expect(cache.preview(saved.id)).toBeUndefined()
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    await vi.waitFor(() => expect(cache.preview(saved.id)?.title).toBe('Saved later'))
    expect(cache.preview(elsewhere.id)).toBeUndefined()
  } finally {
    target.controller.abort()
    vi.useRealTimers()
  }
})

const refused = (status: number, reason?: string) =>
  responseError(Response.json({ error: { errors: [{ reason }] } }, { status }), false)
const failures: Array<[string, 'keeps' | 'drops', () => Error | Promise<Error>]> = [
  ['a lost connection', 'keeps', () => new TypeError('Failed to fetch')],
  ['a 503', 'keeps', () => refused(503)],
  ['a 429', 'keeps', () => refused(429)],
  ['a rate limit', 'keeps', () => refused(403, 'userRateLimitExceeded')],
  ['a quota limit', 'keeps', () => refused(403, 'quotaExceeded')],
  ['a 404', 'drops', () => new MissingFile('Missing')],
  ['trash', 'drops', () => new TrashedFile('Trashed')],
  ['a denied download', 'drops', () => new DownloadDenied('Denied')],
  ['an unclassified 403', 'drops', () => refused(403)],
  ['a file that is not the one asked for', 'drops', () => new AccessLost('Mismatch')],
]

async function sweeping(remembered = true) {
  vi.useFakeTimers()
  const target = await connect()
  const { drive, signal } = target
  const plan = makeBreakdown({ title: 'Before' })
  const { file } = await saveLocal(target, plan, undefined, signal, vi.fn())
  const known = { file: { ...file }, plan }
  target.files.push(file)
  const store = { ...driveViewWriter('unused', () => false), document: vi.fn(), drop: vi.fn() }
  const metadata = vi.spyOn(drive, 'metadata')
  return {
    ...target, file, plan, known, store, metadata,
    start: () => createDocumentCache(target, remembered ? [known] : [], store),
    sweep: () => vi.advanceTimersByTimeAsync(5 * 60_000),
    end() {
      target.controller.abort()
      vi.useRealTimers()
    },
  }
}

it.each(failures)('a background refresh that meets %s %s the preview', async (_, outcome, failure) => {
  const { file, known, store, metadata, start, sweep, end } = await sweeping()
  try {
    metadata.mockRejectedValue(await failure())
    const cache = start()
    await vi.waitFor(() => expect(metadata).toHaveBeenCalledOnce())
    await vi.advanceTimersByTimeAsync(0)
    if (outcome === 'keeps') {
      expect(cache.preview(file.id)).toEqual(known.plan)
      expect(cache.revision(file.id)).toBe(known.file.sha256Checksum)
      expect(store.drop).not.toHaveBeenCalled()
    } else {
      expect(cache.preview(file.id)).toBeNull()
      expect(cache.revision(file.id)).toBeUndefined()
      expect(store.drop).toHaveBeenCalledWith(file.id)
    }
    // Opening asks Drive, whatever the tile shows.
    await expect(cache.read(file)).rejects.toThrow()
    metadata.mockRestore()
    await sweep()
    await vi.waitFor(() => expect(cache.preview(file.id)?.title).toBe('Before'))
  } finally { end() }
})

it('drops the preview of a document whose new content is damaged', async () => {
  const { drive, file, signal, store, start, end } = await sweeping()
  try {
    await drive.upload({ id: file.id, data: new Blob(['{']) }, signal)
    const cache = start()
    await vi.waitFor(() => expect(cache.preview(file.id)).toBeNull())
    expect(store.drop).toHaveBeenCalledWith(file.id)
  } finally { end() }
})

it('keeps the old preview and its revision when only the new content fails to load', async () => {
  const { drive, file, plan, known, signal, start, sweep, end } = await sweeping()
  try {
    await saveEdits(drive, file, { ...plan, title: 'After' }, signal)
    const download = vi.spyOn(drive, 'download').mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const cache = start()
    await expect(cache.read(file)).rejects.toThrow('fetch')
    expect(download).toHaveBeenCalledOnce()
    expect(cache.preview(file.id)?.title).toBe('Before')
    expect(cache.revision(file.id)).toBe(known.file.sha256Checksum)
    await sweep()
    await vi.waitFor(() => expect(cache.preview(file.id)?.title).toBe('After'))
    expect(cache.revision(file.id)).toBe(file.sha256Checksum)
  } finally { end() }
})

it('retries a failed document on the next sweep, even one confirmed moments before', async () => {
  const { file, files, metadata, start, end } = await sweeping()
  try {
    const cache = start()
    await cache.read(file)
    metadata.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await expect(cache.read(file, true)).rejects.toThrow('fetch')
    metadata.mockClear()
    cache.show([...files])
    await vi.waitFor(() => expect(metadata).toHaveBeenCalledOnce())
  } finally { end() }
})

it('says there is no preview after a transient failure with nothing to show, and leaves what is stored', async () => {
  const { file, store, metadata, start, end } = await sweeping(false)
  try {
    metadata.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const cache = start()
    expect(cache.preview(file.id)).toBeUndefined()
    await vi.waitFor(() => expect(cache.preview(file.id)).toBeNull())
    expect(store.drop).not.toHaveBeenCalled()
  } finally { end() }
})

it('a retried private save flags its document if it became shared, then saves a private one', async () => {
  const target = await connect()
  const { drive, signal } = target
  const plan = { ...sample(), video: null }
  const upload = drive.upload.bind(drive)
  vi.spyOn(drive, 'upload').mockImplementationOnce(async (...args) => {
    await upload(...args)
    throw new Error('Connection lost')
  })
  const save = () => saveLocal(target, plan, undefined, signal, vi.fn())
  await expect(save()).rejects.toThrow('Connection lost')
  drive.files.find(item => item.parents?.includes(target.breakdowns.id))!.shared = true
  await expect(save()).rejects.toThrow('now shared')
  expect((await save()).file.shared).toBe(false)
})
