import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createDriveSession } from '../../composables/drive'
import { DriveError, driveExpiredMessage, googleDrive } from '../drive'
import { AccessLost } from '../driveResponse'
import { DownloadDenied, MissingFile } from '../fileTransfers'
import { FakeDrive } from './fakeDrive'

const views = vi.hoisted(() => new Map<string, unknown>())
vi.mock('idb-keyval', () => ({
  createStore: () => async (_mode: string, run: (store: object) => unknown) => run({
    transaction: {},
    get: (key: string) => ({ result: views.get(key), set onsuccess(done: () => void) { done() } }),
    delete: (key: string) => { views.delete(key) },
  }),
  promisifyRequest: async () => {},
  entries: async () => [...views],
  set: async (key: string, value: unknown) => { views.set(key, value) },
  del: async (key: string) => { views.delete(key) },
  clear: async () => { views.clear() },
}))

const signal = new AbortController().signal
const settle = () => vi.advanceTimersByTimeAsync(1)
beforeEach(() => {
  vi.useFakeTimers()
  views.clear()
  const storage = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  })
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

async function add(drive: FakeDrive, id: string, viewed?: string) {
  const file = await drive.upload({ id, create: { parent: 'elsewhere', name: id + '.breakdown' },
    data: new Blob(['{}'], { type: 'application/json' }) }, signal)
  if (viewed) drive.views.set(id, viewed)
  return file
}
const day = (n: number) => new Date(Date.UTC(2026, 0, n)).toISOString()

/** A page in this browser. `load` restores what the browser remembers, `connect` signs in. */
function page(...drives: FakeDrive[]) {
  const login = vi.fn(async () => ({ access_token: drives[0].permissionId, expires_in: 3600 }))
  const session = createDriveSession(login, token => drives.find(drive => drive.permissionId === token)!)
  return {
    session, login,
    get workspace() { return session.workspace.value! },
    ids: () => session.workspace.value!.recent.value.map(file => file.id),
    lapsed: () => session.lapsed.value?.recent.map(file => file.id),
    refresh: () => session.workspace.value!.refreshRecent(signal),
    async load() { session.prepare(); await settle() },
  }
}
async function connected(...drives: FakeDrive[]) {
  const result = page(...drives)
  await result.session.connect()
  return result
}

it('lists the six Breakdowns viewed last in a new browser, newest first, without videos or files never viewed', async () => {
  const drive = new FakeDrive('me')
  for (let n = 1; n <= 8; n++) await add(drive, 'doc' + n, day(n))
  await add(drive, 'unopened')
  const video = await add(drive, 'clip', day(20))
  Object.assign(video, { name: 'clip.mp4', mimeType: 'video/mp4' })
  Object.assign(await add(drive, 'text', day(21)), { name: 'notes.txt', mimeType: 'text/plain' })
  Object.assign(drive.files.find(file => file.id === 'doc7')!, { ownedByMe: false })
  const { ids, refresh } = await connected(drive)
  await refresh()
  expect(ids()).toEqual(['doc8', 'doc7', 'doc6', 'doc5', 'doc4', 'doc3'])
})

it('stops reading Drive’s list at the first file never viewed', async () => {
  const drive = new FakeDrive('me')
  await add(drive, 'one', day(1))
  for (let n = 0; n < 5; n++) await add(drive, 'unopened' + n)
  const list = vi.spyOn(drive, 'listViewed')
  const { ids, refresh } = await connected(drive)
  await refresh()
  expect(ids()).toEqual(['one'])
  expect(list).toHaveBeenCalledTimes(2)
})

it('shows an opened Breakdown first at once, and keeps it after a reload while Drive’s list lags', async () => {
  const drive = new FakeDrive('me')
  await add(drive, 'old', day(1))
  const file = await add(drive, 'new')
  drive.unlistedViews.add('new')
  const first = await connected(drive)
  await first.refresh()
  first.workspace.viewed(file)
  expect(first.ids()).toEqual(['new', 'old'])
  await first.refresh()
  expect(first.ids()).toEqual(['new', 'old'])
  const reloaded = page(drive)
  await reloaded.load()
  expect(reloaded.ids()).toEqual(['new', 'old'])
  await reloaded.refresh()
  expect(reloaded.ids()).toEqual(['new', 'old'])
})

it('sends a view once, and keeps the Breakdown on the list when Drive refuses it', async () => {
  const drive = new FakeDrive('me')
  const file = await add(drive, 'doc')
  drive.viewError = new DriveError('Denied')
  const { workspace, ids, refresh } = await connected(drive)
  workspace.opened(file)
  expect(drive.viewWrites).toEqual([])
  workspace.viewed(file)
  await refresh()
  expect(drive.viewWrites).toEqual(['doc'])
  expect(ids()).toEqual(['doc'])
})

it('drops what Drive no longer finds or no longer lets this account read, also from this browser', async () => {
  const drive = new FakeDrive('me')
  for (const id of ['gone', 'trashed', 'denied', 'kept']) await add(drive, id, day(1))
  const { ids, refresh } = await connected(drive)
  await refresh()
  expect(ids()).toHaveLength(4)
  const listed = await drive.listViewed()
  // The list still holds all of them.
  drive.listViewed = async () => ({ ...listed, files: drive.files.map(file => ({ ...file, viewedByMeTime: day(1) })) })
  const all = [...drive.files]
  drive.getErrors.set('gone', new MissingFile('404'))
  all.find(file => file.id === 'trashed')!.trashed = true
  all.find(file => file.id === 'denied')!.capabilities = { canDownload: false }
  await vi.advanceTimersByTimeAsync(5)
  await refresh()
  await settle()
  expect(ids()).toEqual(['kept'])
  expect([...views.keys()].filter(key => key.includes('/recent/'))).toEqual(['me/recent/kept'])
})

it.each([
  ['offline', new TypeError('Failed to fetch')],
  ['an expired sign-in', new AccessLost(driveExpiredMessage)],
  ['a limit', new DriveError('Drive request limit reached.')],
  ['an unclear denial', new AccessLost('Drive denied this request.')],
])('keeps everything when the check fails for another reason: %s', async (_name, error) => {
  const drive = new FakeDrive('me')
  await add(drive, 'doc', day(1))
  const { workspace, ids, refresh } = await connected(drive)
  await refresh()
  drive.metadata = async () => { throw error }
  await refresh()
  expect(ids()).toEqual(['doc'])
  workspace.openFailed('doc', error)
  expect(ids()).toEqual(['doc'])
  drive.listViewed = async () => { throw error }
  await expect(refresh()).rejects.toBe(error)
  expect(ids()).toEqual(['doc'])
  workspace.openFailed('doc', new DownloadDenied('Denied'))
  expect(ids()).toEqual([])
})

it('keeps what was opened, and drops what failed to open, while a refresh is running', async () => {
  const drive = new FakeDrive('me')
  await add(drive, 'gone', day(2))
  await add(drive, 'old', day(1))
  const file = await add(drive, 'new')
  const { workspace, ids, refresh } = await connected(drive)
  await refresh()
  const metadata = drive.metadata.bind(drive)
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  drive.metadata = async ref => { const result = await metadata(ref); await held; return result }
  const running = refresh()
  await settle()
  workspace.viewed(file)
  workspace.openFailed('gone', new MissingFile('404'))
  release()
  await running
  expect(ids()).toEqual(['new', 'old'])
})

it('changes nothing after the refresh is replaced or the connection ends', async () => {
  const drive = new FakeDrive('me')
  await add(drive, 'doc', day(1))
  const { session, workspace } = await connected(drive)
  const attempt = new AbortController()
  const replaced = workspace.refreshRecent(attempt.signal)
  attempt.abort()
  await expect(replaced).rejects.toThrow()
  const ended = workspace.refreshRecent(signal)
  void session.disconnect()
  await expect(ended).rejects.toThrow()
  await settle()
  expect(workspace.recent.value).toEqual([])
  expect(views.size).toBe(0)
})

it('comes back from Drive after Disconnect, and never mixes accounts', async () => {
  const a = new FakeDrive('a')
  const b = new FakeDrive('b')
  await add(a, 'a-doc', day(1))
  await add(b, 'b-doc', day(2))
  const first = await connected(a)
  await first.refresh()
  await first.session.disconnect()
  expect(first.lapsed()).toBeUndefined()
  const other = await connected(b, a)
  expect(other.ids()).toEqual([])
  await other.refresh()
  expect(other.ids()).toEqual(['b-doc'])
  other.login.mockResolvedValueOnce({ access_token: 'a', expires_in: 3600 })
  await other.session.connect()
  expect(other.ids()).toEqual([])
  await other.refresh()
  expect(other.ids()).toEqual(['a-doc'])
})

it('one tab does not erase what another tab just opened', async () => {
  const drive = new FakeDrive('me')
  const file = await add(drive, 'new')
  await add(drive, 'old', day(1))
  drive.unlistedViews.add('new')
  const a = await connected(drive)
  const b = await connected(drive)
  a.workspace.viewed(file)
  await b.refresh()
  await settle()
  const later = page(drive)
  await later.load()
  expect(later.ids()).toEqual(['new', 'old'])
})

it('making room for a new item does not erase one another tab just viewed again', async () => {
  const drive = new FakeDrive('me')
  for (let n = 1; n <= 6; n++) await add(drive, 'doc' + n, day(n))
  const file = await add(drive, 'new')
  drive.viewError = new DriveError('Denied')
  const a = await connected(drive)
  const b = await connected(drive)
  await a.refresh()
  await b.refresh()
  a.workspace.viewed(drive.files.find(item => item.id === 'doc1')!)
  await settle()
  // This tab still has the older time, so doc1 is the one to go.
  b.workspace.viewed(file)
  expect(b.ids()).not.toContain('doc1')
  await settle()
  const later = page(drive)
  await later.load()
  expect(later.ids()).toEqual(['new', 'doc1', 'doc6', 'doc5', 'doc4', 'doc3'])
  await settle()
  expect([...views.keys()].filter(key => key.includes('/recent/'))).toHaveLength(6)
})

it('keeps the list after expiry and two reloads until the account reconnects', async () => {
  const drive = new FakeDrive('me')
  await add(drive, 'doc', day(1))
  const first = await connected(drive)
  await first.refresh()
  await vi.advanceTimersByTimeAsync(3600_000)
  expect(first.session.workspace.value).toBeUndefined()
  expect(first.lapsed()).toEqual(['doc'])
  for (let n = 0; n < 2; n++) {
    const reloaded = page(drive)
    await reloaded.load()
    expect(reloaded.session.workspace.value).toBeUndefined()
    expect(reloaded.lapsed()).toEqual(['doc'])
  }
  await first.session.connect()
  expect(first.lapsed()).toBeUndefined()
  expect(first.ids()).toEqual(['doc'])
})

it('keeps the list when a reload cannot reach Drive', async () => {
  const drive = new FakeDrive('me')
  await add(drive, 'doc', day(1))
  await (await connected(drive)).session.workspace.value!.refreshRecent(signal)
  drive.account = async () => { throw new TypeError('Failed to fetch') }
  const offline = page(drive)
  await offline.load()
  expect(offline.session.workspace.value).toBeUndefined()
  expect(offline.lapsed()).toEqual(['doc'])
  expect(offline.session.error.value).toContain('Check your connection')
})

it('after a failed switch shows the remembered account’s list, and after Disconnect none', async () => {
  const a = new FakeDrive('a')
  const b = new FakeDrive('b')
  await add(a, 'a-doc', day(1))
  const { session, refresh, lapsed, login } = await connected(a, b)
  await refresh()
  b.account = async () => { throw new DriveError('Try again') }
  login.mockResolvedValueOnce({ access_token: 'b', expires_in: 3600 })
  await session.connect()
  await settle()
  expect(session.lapsed.value).toMatchObject({ account: 'a' })
  expect(lapsed()).toEqual(['a-doc'])
  await session.disconnect()
  expect(lapsed()).toBeUndefined()
  const reloaded = page(a)
  await reloaded.load()
  expect(reloaded.lapsed()).toBeUndefined()
})

it('asks Drive for the viewed list in order, and writes a view with the resource key as metadata only', async () => {
  const requests: Array<{ url: URL; init?: RequestInit }> = []
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    requests.push({ url: new URL(url), init })
    return new Response(JSON.stringify({ files: [], id: 'doc' }))
  })
  const drive = googleDrive('token', signal)
  await drive.listViewed()
  await drive.view({ id: 'doc', resourceKey: 'key' }, day(1), signal)
  const [list, view] = requests
  expect(list.url.searchParams.get('orderBy')).toBe('viewedByMeTime desc')
  expect(list.url.searchParams.get('fields')).toContain('viewedByMeTime')
  expect(view.url.pathname).toBe('/drive/v3/files/doc')
  expect(view.init).toMatchObject({ method: 'PATCH', body: JSON.stringify({ viewedByMeTime: day(1) }) })
  expect(new Headers(view.init!.headers).get('X-Goog-Drive-Resource-Keys')).toBe('doc/key')
})
