import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createDriveSession } from '../../composables/drive'
import { DriveError, driveExpiredMessage, type DriveFile } from '../drive'
import { offerVideoTrash } from '../driveLibrary'
import { AccessLost } from '../driveResponse'
import { appUrl, linkedFiles } from '../driveSharing'
import { makeBreakdown } from '../seed'
import { exportBreakdown } from '../transfer'
import type { Breakdown } from '../types'
import { FakeDrive } from './fakeDrive'

const views = vi.hoisted(() => new Map<string, unknown>())
const storage = vi.hoisted(() => ({ failRead: false }))
vi.mock('idb-keyval', () => ({
  // One transaction at a time, with the requests the app makes in it.
  createStore: () => async (_mode: string, run: (store: object) => unknown) => run({
    transaction: {},
    get: (key: string) => ({ result: views.get(key), set onsuccess(done: () => void) { done() } }),
    delete: (key: string) => { views.delete(key) },
    put: (value: unknown, key: string) => { views.set(key, value) },
    getAll: ([from, to]: [string, string]) => ({
      result: [...views].filter(([key]) => key >= from && key <= to).map(([, value]) => value),
      set onsuccess(done: () => void) { done() },
    }),
  }),
  promisifyRequest: async (request: { result?: unknown }) => request.result,
  entries: async () => {
    if (!storage.failRead) return [...views]
    storage.failRead = false
    throw new Error('Blocked')
  },
  set: async (key: string, value: unknown) => { views.set(key, value) },
  del: async (key: string) => { views.delete(key) },
  clear: async () => { views.clear() },
}))

const signal = new AbortController().signal
let sessions: ReturnType<typeof createDriveSession>[] = []
beforeEach(() => {
  const storage = new Map<string, string>()
  vi.stubGlobal('IDBKeyRange', { bound: (from: string, to: string) => [from, to] })
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  })
  vi.stubGlobal('location', { origin: 'https://example.test', pathname: '/app/' })
})
afterEach(async () => {
  storage.failRead = false
  await Promise.all(sessions.map(session => session.disconnect()))
  sessions = []
  vi.unstubAllGlobals()
})

async function share(drive: FakeDrive, id: string, change: Partial<DriveFile> = {}, video: Breakdown['video'] = null) {
  const data = new Blob([JSON.stringify(exportBreakdown(makeBreakdown({ title: id, video })))], { type: 'application/json' })
  const file = await drive.upload({ id, create: { parent: 'elsewhere', name: id + '.breakdown' }, data }, signal)
  return Object.assign(file, { ownedByMe: false, parents: undefined, capabilities: { canDownload: true } }, change)
}
/** A connection in a browser that remembers nothing. */
async function connect(drive: FakeDrive) {
  const session = createDriveSession(async () => ({ access_token: drive.permissionId, expires_in: 3600 }), () => drive)
  sessions.push(session)
  await session.connect()
  const workspace = session.workspace.value!
  return { workspace, ids: () => workspace.shared.value.map(file => file.id).sort(), refresh: () => workspace.refreshShared(signal) }
}

it('lists every page of shared Breakdowns in a new browser, and nothing owned or of another kind', async () => {
  const drive = new FakeDrive('reader')
  await share(drive, 'one')
  await share(drive, 'two')
  await share(drive, 'mine', { ownedByMe: true })
  await share(drive, 'clip', { name: 'clip.mp4', mimeType: 'video/mp4' })
  const { workspace, ids, refresh } = await connect(drive)
  await refresh()
  expect(ids()).toEqual(['one', 'two'])
  expect(workspace.known.has('one')).toBe(true)
})

it('keeps an opened Breakdown that the list leaves out, and drops it once Drive no longer finds it', async () => {
  const drive = new FakeDrive('reader')
  const file = await share(drive, 'late', { resourceKey: 'key' })
  drive.unlisted.add('late')
  const { workspace, ids, refresh } = await connect(drive)
  workspace.opened(file)
  workspace.viewed(file)
  await refresh()
  expect(ids()).toEqual(['late'])
  // Drive lists the file without its key. The key it was opened with still opens it.
  drive.unlisted.clear()
  const listShared = drive.listShared.bind(drive)
  drive.listShared = async (...args) => {
    const page = await listShared(...args)
    return { ...page, files: page.files.map(item => ({ ...item, resourceKey: undefined })) }
  }
  await refresh()
  expect(workspace.shared.value).toMatchObject([{ id: 'late', resourceKey: 'key' }])
  drive.files = drive.files.filter(item => item.id !== 'late')
  await refresh()
  expect(ids()).toEqual([])
  expect(workspace.known.has('late')).toBe(false)
  expect(workspace.recent.value).toEqual([])
  expect(workspace.documents.preview('late')).toBeUndefined()
})

it('never shows a file the list still holds after access was removed', async () => {
  const drive = new FakeDrive('reader')
  const file = await share(drive, 'revoked')
  const { workspace, ids, refresh } = await connect(drive)
  drive.listShared = async () => ({ files: [{ ...file }] })
  drive.files = drive.files.filter(item => item.id !== 'revoked')
  const seen: string[][] = []
  const stop = vi.spyOn(workspace.documents, 'read').mockImplementation(async () => { seen.push(ids()); throw await drive.metadata(file).catch(error => error) })
  await refresh()
  stop.mockRestore()
  expect(seen).toEqual([[]])
  expect(ids()).toEqual([])
})

it.each([
  ['a failed list', (drive: FakeDrive) => { drive.sharedListError = new DriveError('Try again') }],
  ['an expired grant', (drive: FakeDrive) => { drive.sharedListError = new AccessLost(driveExpiredMessage) }],
  ['an incomplete list', (drive: FakeDrive) => { drive.sharedListIncomplete = true }],
])('does not treat %s as lost access', async (_name, fail) => {
  const drive = new FakeDrive('reader')
  await share(drive, 'kept')
  const { ids, refresh } = await connect(drive)
  await refresh()
  fail(drive)
  drive.files = drive.files.filter(item => item.id !== 'kept')
  await expect(refresh()).rejects.toThrow()
  expect(ids()).toEqual(['kept'])
})

it('keeps a Breakdown whose own check is denied or fails for another reason than a 404', async () => {
  const drive = new FakeDrive('reader')
  await share(drive, 'kept')
  const { ids, refresh } = await connect(drive)
  await refresh()
  for (const error of [new DriveError('Rate limited'), new AccessLost('Denied')]) {
    drive.getErrors.set('kept', error)
    await refresh()
    expect(ids()).toEqual(['kept'])
  }
})

it('keeps a Breakdown approved while an older check of it reports a 404', async () => {
  const drive = new FakeDrive('reader')
  const file = await share(drive, 'approved')
  const { workspace, ids, refresh } = await connect(drive)
  workspace.opened(file)
  drive.unlisted.add('approved')
  const read = vi.spyOn(workspace.documents, 'read').mockImplementation(async () => {
    workspace.opened({ ...file })
    throw await drive.metadata({ id: 'gone' }).catch(error => error)
  })
  await refresh()
  read.mockRestore()
  expect(ids()).toEqual(['approved'])
})

it('changes nothing after the connection ends or the refresh is replaced', async () => {
  const drive = new FakeDrive('reader')
  await share(drive, 'late')
  const { workspace, ids } = await connect(drive)
  const attempt = new AbortController()
  let answer!: () => void
  const listShared = drive.listShared.bind(drive)
  drive.listShared = async (...args) => {
    await new Promise<void>(resolve => { answer = resolve })
    return listShared(...args.slice(0, 1) as [string?])
  }
  const replaced = workspace.refreshShared(attempt.signal)
  attempt.abort()
  answer()
  await expect(replaced).rejects.toThrow()
  const ended = workspace.refreshShared(signal)
  await sessions[0].disconnect()
  answer()
  await expect(ended).rejects.toThrow()
  expect(ids()).toEqual([])
})

it('names the Video and both resource keys in an app link, and reads links without them', () => {
  const parse = (url: string) => {
    const [, id, query] = /#\/drive\/([^?]+)\??(.*)$/.exec(url)!
    return linkedFiles(id, Object.fromEntries(new URLSearchParams(query)))
  }
  const document = { id: 'doc', resourceKey: 'a-1' }
  const video = { id: 'clip', resourceKey: 'b_2' }
  expect(parse(appUrl(document, video))).toEqual({ document, video })
  expect(appUrl({ id: 'doc' }, { id: 'clip' })).toBe('https://example.test/app/#/drive/doc?video=clip')
  expect(appUrl({ id: 'doc' })).toBe('https://example.test/app/#/drive/doc')
  expect(parse(appUrl({ id: 'doc' })).video).toBeUndefined()
  expect(linkedFiles('doc', { video: 'a,b', videokey: 'c' }).video).toBeUndefined()
  expect(linkedFiles('doc', { video: ['a', 'b'] }).video).toBeUndefined()
})

/** What a browser holds that opened `file` before #17. */
function openedBefore(drive: FakeDrive, file: DriveFile) {
  views.set(drive.permissionId + '/shared/' + file.id, { id: file.id, resourceKey: file.resourceKey })
}

it('counts a Breakdown opened before #17 as a use of its Video, although Drive leaves it out of the list', async () => {
  const drive = new FakeDrive('reader')
  const video = await drive.upload({ id: 'clip', create: { parent: 'elsewhere', name: 'clip.mp4' },
    data: new Blob(['clip'], { type: 'video/mp4' }) }, signal)
  const file = await share(drive, 'teacher', { resourceKey: 'key' }, { kind: 'drive', id: video.id })
  drive.unlisted.add(file.id)
  openedBefore(drive, file)
  const { workspace, ids, refresh } = await connect(drive)
  const ask = vi.fn(async () => true)
  // Before any refresh of the shared list, and after the check that gives it a tile.
  await offerVideoTrash(workspace, workspace.references, video, signal, ask)
  await refresh()
  expect(ids()).toEqual(['teacher'])
  await vi.waitFor(() => expect(views.get('reader/shared/teacher')).toHaveProperty('name'))
  const later = await connect(drive)
  expect(later.ids()).toEqual(['teacher'])
  expect(later.workspace.known.get('teacher')).toMatchObject({ resourceKey: 'key' })
  await offerVideoTrash(later.workspace, later.workspace.references, video, signal, ask)
  expect(ask).not.toHaveBeenCalled()
  expect(video.trashed).toBeFalsy()
})

it('keeps a Breakdown opened before #17 through a failed check, and drops it on a 404', async () => {
  const drive = new FakeDrive('reader')
  const file = await share(drive, 'teacher')
  drive.unlisted.add(file.id)
  openedBefore(drive, file)
  drive.getErrors.set(file.id, new DriveError('Rate limited'))
  const { workspace, ids, refresh } = await connect(drive)
  await refresh()
  // Only its ID is known, so there is no tile to show yet.
  expect(ids()).toEqual([])
  expect(workspace.known.has(file.id)).toBe(true)
  const later = await connect(drive)
  expect(later.workspace.known.has(file.id)).toBe(true)
  drive.getErrors.clear()
  drive.files = drive.files.filter(item => item.id !== file.id)
  await later.refresh()
  expect(later.workspace.known.has(file.id)).toBe(false)
  await vi.waitFor(() => expect(views.has('reader/shared/teacher')).toBe(false))
})

it('counts a Breakdown opened in another tab as a use of its Video, in that tab, this one and later', async () => {
  const drive = new FakeDrive('reader')
  const video = await drive.upload({ id: 'clip', create: { parent: 'elsewhere', name: 'clip.mp4' },
    data: new Blob(['clip'], { type: 'video/mp4' }) }, signal)
  const file = await share(drive, 'teacher', {}, { kind: 'drive', id: video.id })
  await share(drive, 'listed')
  drive.unlisted.add(file.id)
  const opening = await connect(drive)
  const other = await connect(drive)
  opening.workspace.opened(file)
  await vi.waitFor(() => expect(views.size).toBeGreaterThan(0))
  // The other tab never saw it. Its refresh must not erase what this one remembered.
  await other.refresh()
  const later = await connect(drive)
  const ask = vi.fn(async () => true)
  for (const { workspace } of [opening, other, later]) {
    await offerVideoTrash(workspace, workspace.references, video, signal, ask)
  }
  expect(later.ids()).toEqual(['listed', 'teacher'])
  expect(ask).not.toHaveBeenCalled()
  expect(video.trashed).toBeFalsy()
})

/** Two tabs on one account, a Video it owns, and a shared Breakdown using it that Drive never lists. */
async function twoTabs() {
  const drive = new FakeDrive('reader')
  const video = await drive.upload({ id: 'clip', create: { parent: 'elsewhere', name: 'clip.mp4' },
    data: new Blob(['clip'], { type: 'video/mp4' }) }, signal)
  const file = await share(drive, 'teacher', {}, { kind: 'drive', id: video.id })
  drive.unlisted.add(file.id)
  const ask = vi.fn(async () => true)
  const cleanUp = async (workspace: Awaited<ReturnType<typeof connect>>['workspace']) =>
    offerVideoTrash(workspace, workspace.references, video, signal, ask)
  return { drive, video, file, ask, cleanUp, key: 'reader/shared/teacher' }
}

it.each(['before #17', 'by this version'])('an older 404 in one tab keeps what another tab confirmed since, when first remembered %s', async when => {
  const { drive, video, file, ask, cleanUp, key } = await twoTabs()
  if (when === 'before #17') openedBefore(drive, file)
  else (await connect(drive)).workspace.opened(file)
  await vi.waitFor(() => expect(views.has(key)).toBe(true))
  const a = await connect(drive)
  const b = await connect(drive)
  let fail!: () => void
  const missing = await drive.metadata({ id: 'gone' }).catch(error => error)
  vi.spyOn(b.workspace.documents, 'read').mockImplementationOnce(() => new Promise((_, reject) => { fail = () => reject(missing) }))
  const refreshing = b.refresh()
  await vi.waitFor(() => expect(fail).toBeDefined())
  const stored = views.get(key)
  a.workspace.opened(file)
  await vi.waitFor(() => expect(views.get(key)).not.toBe(stored))
  fail()
  await refreshing
  await cleanUp(b.workspace)
  expect(ask).not.toHaveBeenCalled()
  expect(video.trashed).toBeFalsy()
  expect(views.has(key)).toBe(true)
  // A later 404 is news about the file, so it does remove the entry.
  drive.files = drive.files.filter(item => item !== file)
  await new Promise(resolve => setTimeout(resolve, 2))
  await a.refresh()
  await vi.waitFor(() => expect(views.has(key)).toBe(false))
})

it('counts a Breakdown another tab opens while the cleanup question is on screen', async () => {
  const { drive, video, file, ask, cleanUp, key } = await twoTabs()
  const a = await connect(drive)
  const b = await connect(drive)
  ask.mockImplementationOnce(async () => {
    a.workspace.opened(file)
    await vi.waitFor(() => expect(views.has(key)).toBe(true))
    return true
  })
  await expect(cleanUp(b.workspace)).rejects.toThrow('changed')
  expect(video.trashed).toBeFalsy()
})

it('keeps the Video when this browser’s remembered Breakdowns can’t be read', async () => {
  const { drive, video, file, ask, cleanUp, key } = await twoTabs()
  const a = await connect(drive)
  const b = await connect(drive)
  a.workspace.opened(file)
  await vi.waitFor(() => expect(views.has(key)).toBe(true))
  storage.failRead = true
  await expect(cleanUp(b.workspace)).rejects.toThrow('Blocked')
  expect(ask).not.toHaveBeenCalled()
  expect(video.trashed).toBeFalsy()
})

it('still counts a shared Breakdown after its ownership moved to this account', async () => {
  const { drive, video, file, ask, cleanUp } = await twoTabs()
  const before = await connect(drive)
  before.workspace.opened(file)
  file.ownedByMe = true
  await before.refresh()
  expect(before.ids()).toEqual([])
  const later = await connect(drive)
  expect(later.ids()).toEqual([])
  await cleanUp(later.workspace)
  expect(ask).not.toHaveBeenCalled()
  expect(video.trashed).toBeFalsy()
})

it('counts a Breakdown another tab opens while cleanup is still listing Drive, even with nothing else to check', async () => {
  const { drive, video, file, ask, cleanUp, key } = await twoTabs()
  const a = await connect(drive)
  const b = await connect(drive)
  const listShared = drive.listShared.bind(drive)
  drive.listShared = async (...args) => {
    a.workspace.opened(file)
    await vi.waitFor(() => expect(views.has(key)).toBe(true))
    return listShared(...args)
  }
  await cleanUp(b.workspace)
  expect(ask).not.toHaveBeenCalled()
  expect(video.trashed).toBeFalsy()
})

it('offers cleanup again once another tab found that a Breakdown it opened is gone', async () => {
  const { drive, video, file, ask, cleanUp, key } = await twoTabs()
  const a = await connect(drive)
  const b = await connect(drive)
  a.workspace.opened(file)
  await vi.waitFor(() => expect(views.has(key)).toBe(true))
  await cleanUp(b.workspace)
  expect(ask).not.toHaveBeenCalled()
  drive.files = drive.files.filter(item => item !== file)
  await new Promise(resolve => setTimeout(resolve, 2))
  await a.refresh()
  await vi.waitFor(() => expect(views.has(key)).toBe(false))
  ask.mockResolvedValueOnce(false)
  await cleanUp(b.workspace)
  expect(ask).toHaveBeenCalledOnce()
  expect(video.trashed).toBeFalsy()
})

it('a listing asked for before something left keeps it out, and one asked for afterwards decides again', async () => {
  const drive = new FakeDrive('owner')
  const { workspace } = await connect(drive)
  const { breakdowns: root } = workspace
  const course = drive.seedFolder(root.id, 'Course', true)
  const [trashed, moved] = await Promise.all(['trashed', 'moved'].map(id => share(drive, id, { ownedByMe: true })))
  const settle = workspace.asking()
  workspace.removed('trashed')
  workspace.moved(moved, course, root)
  expect(settle(course, [trashed, moved])).toEqual([])
  // It left Course only, so the folder it went to keeps it.
  expect(settle(root, [trashed, moved])).toEqual([moved])
  expect(workspace.asking()(course, [trashed, moved])).toEqual([trashed, moved])
  // Each folder it left keeps it out until it comes back there.
  const other = drive.seedFolder(root.id, 'Other', true)
  workspace.moved(moved, root, other)
  expect([course, root, other].map(folder => settle(folder, [moved]).length)).toEqual([0, 0, 1])
  workspace.moved(moved, other, course)
  expect([course, root, other].map(folder => settle(folder, [moved]).length)).toEqual([1, 0, 0])
  workspace.moved(moved, course, root)
  // Discovery can answer after a tile from the remembered view was deleted.
  workspace.discovered({ ...workspace, files: [trashed, moved] })
  expect(workspace.files).toEqual([moved])
})

it('a Recent refresh keeps out what was trashed after its own check, while another file was still being checked', async () => {
  const drive = new FakeDrive('owner')
  await Promise.all(['trashed', 'slow'].map(id => share(drive, id, { ownedByMe: true })))
  const { workspace } = await connect(drive)
  for (const id of ['trashed', 'slow']) drive.views.set(id, new Date().toISOString())
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const metadata = drive.metadata.bind(drive)
  const answered: string[] = []
  drive.metadata = async ref => {
    const file = await metadata(ref)
    if (ref.id === 'slow') await gate
    answered.push(ref.id)
    return file
  }
  const refresh = workspace.refreshRecent(signal)
  await vi.waitFor(() => expect(answered).toEqual(['trashed']))
  workspace.removed('trashed')
  release()
  await refresh
  expect(workspace.recent.value.map(file => file.id)).toEqual(['slow'])
})
