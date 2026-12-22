import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createDriveSession } from '../../composables/drive'
import { DriveError, driveExpiredMessage, type DriveFile } from '../drive'
import { AccessLost } from '../driveResponse'
import { appUrl, linkedFiles } from '../driveSharing'
import { makeBreakdown } from '../seed'
import { exportBreakdown } from '../transfer'
import { FakeDrive } from './fakeDrive'

const signal = new AbortController().signal
let sessions: ReturnType<typeof createDriveSession>[] = []
beforeEach(() => {
  const storage = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  })
  vi.stubGlobal('location', { origin: 'https://example.test', pathname: '/app/' })
})
afterEach(async () => {
  await Promise.all(sessions.map(session => session.disconnect()))
  sessions = []
  vi.unstubAllGlobals()
})

async function share(drive: FakeDrive, id: string, change: Partial<DriveFile> = {}) {
  const data = new Blob([JSON.stringify(exportBreakdown(makeBreakdown({ title: id })))], { type: 'application/json' })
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
  expect(workspace.recent).toEqual([])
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
