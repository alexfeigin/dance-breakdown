import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createDriveSession } from '../../composables/drive'
import { authorize } from '../googleAuth'
import { discoverWorkspace, DriveError, FolderUnavailable, googleDrive } from '../drive'
import { FakeDrive } from './fakeDrive'

beforeEach(() => {
  const cache = new Map()
  vi.stubGlobal('localStorage', { getItem: cache.get.bind(cache), setItem: cache.set.bind(cache) })
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const discover = (drive: FakeDrive) => discoverWorkspace(drive, localStorage, new AbortController().signal)

it('finds later pages and reuses IDs after renames, duplicates and account switches', async () => {
  const a = new FakeDrive('a')
  const b = new FakeDrive('b')
  await a.createFolder('root', 'Other')
  const existing = await a.createFolder('root', 'Dance Breakdown')
  const first = await discover(a)
  expect(first.root.id).toBe(existing.id)
  existing.name = 'Renamed'
  await a.createFolder('root', 'Dance Breakdown')
  await a.createFolder(first.root.id, 'Videos')
  expect((await discover(b)).root.id).not.toBe(existing.id)
  expect(await discover(a)).toEqual(first)
  expect(a.files).toHaveLength(6)
  expect(b.files).toHaveLength(3)
})

it('stops on ambiguity across pages without writing', async () => {
  const a = new FakeDrive('a')
  await a.createFolder('root', 'Dance Breakdown')
  await a.createFolder('root', 'Dance Breakdown')
  await expect(discover(a)).rejects.toThrow('Multiple folders')
  expect(a.files).toHaveLength(2)
})

it('retries after a partial failure without creating duplicates', async () => {
  const a = new FakeDrive('a')
  const create = a.createFolder.bind(a)
  vi.spyOn(a, 'createFolder').mockImplementationOnce(async (parent, name) => {
    await create(parent, name)
    throw Error('Lost response')
  })
  await expect(discover(a)).rejects.toThrow()
  a.writable = false
  await expect(discover(a)).rejects.toThrow('Permission denied')
  a.writable = true
  await discover(a)
  expect(a.files).toHaveLength(3)
})

const grant = async () => ({ access_token: 'test', expires_in: 10 })
it('ignores late account results and keeps the previous workspace on denial until expiry', async () => {
  vi.useFakeTimers()
  const a = new FakeDrive('a')
  const b = new FakeDrive('b')
  let finish!: (account: { permissionId: string }) => void
  const delayed = new Promise<{ permissionId: string }>(resolve => { finish = resolve })
  vi.spyOn(a, 'account').mockReturnValueOnce(delayed)
  const login = vi.fn(grant)
  const session = createDriveSession(login, vi.fn(() => b).mockReturnValueOnce(a))
  const late = session.connect()
  await vi.advanceTimersByTimeAsync(1)
  await session.connect()
  finish({ permissionId: 'a' })
  await late
  expect(session.workspace.value?.account.permissionId).toBe('b')
  expect(a.files).toHaveLength(0)
  login.mockRejectedValueOnce(new DriveError('Denied'))
  const switching = session.connect()
  await switching
  expect(session.workspace.value?.account.permissionId).toBe('b')
  expect(session.error.value).toBe('Denied')
  await vi.advanceTimersByTimeAsync(10000)
  expect(session.workspace.value).toBeUndefined()
  expect(session.lapsed.value?.account).toBe('b')
  expect(session.error.value).toBe('')
})

it('reports missing configuration without opening a popup', async () => {
  vi.stubEnv('VITE_DRIVE_CLIENT', '')
  try {
    const session = createDriveSession()
    await session.connect()
    expect(session.error.value).toContain('not configured')
  } finally {
    vi.unstubAllEnvs()
  }
})

it.each(['denied', 'blocked'])('handles a %s Google popup before calling Drive', async outcome => {
  vi.stubEnv('VITE_DRIVE_CLIENT', 'test-client')
  const api = vi.fn()
  vi.stubGlobal('window', { google: { accounts: { oauth2: {
    initTokenClient: (options: { callback: (value: object) => void; error_callback: () => void }) => ({
      requestAccessToken() {
        if (outcome === 'denied') options.callback({ error: 'access_denied' })
        else options.error_callback()
      },
    }),
  } } } })
  try {
    const session = createDriveSession(undefined, api)
    await session.connect()
    // A closed or blocked window is not an error.
    expect(outcome === 'denied' ? session.error.value : session.info.value).toContain(outcome)
    expect(outcome === 'denied' ? session.info.value : session.error.value).toBe('')
    expect(api).not.toHaveBeenCalled()
  } finally {
    vi.unstubAllEnvs()
  }
})

it('shows only the selected account’s files on A → B → A', async () => {
  const a = new FakeDrive('a')
  const b = new FakeDrive('b')
  const first = await discover(a)
  for (const name of ['Lesson', 'Practice']) {
    a.files.push({ id: name, name, mimeType: 'application/json', parents: [first.breakdowns.id] })
  }
  const api = vi.fn(() => a).mockReturnValueOnce(a).mockReturnValueOnce(b)
  const session = createDriveSession(grant, api)
  await session.connect()
  expect(session.workspace.value?.files.map(f => f.name)).toEqual(['Lesson', 'Practice'])
  await session.connect()
  expect(session.workspace.value?.files).toEqual([])
  await session.connect()
  expect(session.workspace.value?.root.id).toBe(first.root.id)
  expect(session.workspace.value?.files).toHaveLength(2)
  session.disconnect()
})

it.each(['deleted', 'denied', 'trashed', 'transferred'])('recovers a %s cached folder only with confirmation', async reason => {
  const drive = new FakeDrive('a')
  const { videos, root } = await discover(drive)
  if (reason === 'deleted') drive.files = drive.files.filter(file => file.id !== videos.id)
  if (reason === 'denied') {
    drive.getErrors.set(videos.id, new FolderUnavailable('Denied'))
    videos.name = 'Unavailable'
  }
  if (reason === 'trashed') videos.trashed = true
  if (reason === 'transferred') videos.ownedByMe = false
  const before = drive.files.length
  await expect(discover(drive)).rejects.toThrow(reason === 'trashed' ? 'Restore' : 'folder')
  expect(drive.files).toHaveLength(before)
  const confirmed = await discoverWorkspace(drive, localStorage, new AbortController().signal, () => true)
  expect(confirmed.root.id).toBe(root.id)
  expect(confirmed.videos.id).not.toBe(videos.id)
  expect((await discover(drive)).videos.id).toBe(confirmed.videos.id)
  expect(drive.files).toHaveLength(before + 1)
})

it('rejects ambiguous replacements and reuses an existing unique one after confirmation', async () => {
  const drive = new FakeDrive('a')
  const { root } = await discover(drive)
  root.trashed = true
  const other = await drive.createFolder('root', root.name)
  const extra = await drive.createFolder('root', root.name)
  const confirm = vi.fn(() => true)
  const retry = () => discoverWorkspace(drive, localStorage, new AbortController().signal, confirm)
  await expect(retry()).rejects.toThrow('Multiple folders')
  expect(confirm).not.toHaveBeenCalled()
  extra.trashed = true
  expect((await retry()).root.id).toBe(other.id)
  expect(confirm).toHaveBeenCalledOnce()
})

it('never creates from incomplete listings, transient errors or failed authorization', async () => {
  const drive = new FakeDrive('a')
  drive.incompleteSearch = true
  await expect(discover(drive)).rejects.toThrow('incomplete')
  drive.incompleteSearch = false
  drive.listError = new DriveError('Expired')
  await expect(discover(drive)).rejects.toThrow('Expired')
  expect(drive.files).toHaveLength(0)
  drive.listError = undefined
  const { root } = await discover(drive)
  drive.getErrors.set(root.id, new DriveError('Rate limit'))
  await expect(discover(drive)).rejects.toThrow('Rate limit')
  expect(drive.files).toHaveLength(3)
})

it.each([
  [401, '', 'expired'],
  [403, 'rateLimitExceeded', 'request limit'],
  [403, 'accessNotConfigured', 'disabled'],
  [403, 'storageQuotaExceeded', 'storage is full'],
  [403, 'dailyLimitExceeded', 'quota'],
  [403, 'forbidden', 'denied'],
  [403, 'insufficientFilePermissions', 'denied access'],
  [404, '', 'missing'],
  [429, '', 'request limit'],
] as const)('maps Drive %i %s to actionable errors', async (status, reason, expected) => {
  vi.stubGlobal('fetch', async () => Response.json({ error: { errors: [{ reason }] } }, { status }))
  const drive = googleDrive('test', new AbortController().signal)
  const error = await drive.get('folder').catch(cause => cause)
  expect(error.message).toContain(expected)
  expect(error instanceof FolderUnavailable).toBe(status === 404 || reason === 'insufficientFilePermissions')
})

it('limits listings to live children and sends pagination separately from authorization', async () => {
  const fetch = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ files: [] }))
  vi.stubGlobal('fetch', fetch)
  await googleDrive('test', new AbortController().signal).list('parent', 'next+page')
  const [url, options] = fetch.mock.calls[0]
  const params = new URL(url).searchParams
  expect(params.get('q')).toBe("trashed=false and 'parent' in parents")
  expect(params.get('pageToken')).toBe('next+page')
  expect(url).not.toContain('test')
  expect(new Headers(options.headers).get('Authorization')).toBe('Bearer test')
})

it('opens the prepared popup synchronously and settles on cancellation', async () => {
  vi.stubEnv('VITE_DRIVE_CLIENT', 'client')
  const requestAccessToken = vi.fn()
  const initTokenClient = () => ({ requestAccessToken })
  vi.stubGlobal('window', { google: { accounts: { oauth2: { initTokenClient } } } })
  try {
    const controller = new AbortController()
    const result = authorize(controller.signal)
    expect(requestAccessToken).toHaveBeenCalledOnce()
    controller.abort()
    await expect(result).rejects.toMatchObject({ name: 'AbortError' })
  } finally {
    vi.unstubAllEnvs()
  }
})

it('never opens a popup after waiting for a cold script load', async () => {
  vi.stubEnv('VITE_DRIVE_CLIENT', 'client')
  vi.stubGlobal('window', {})
  const initTokenClient = vi.fn()
  const script = { onload: vi.fn() }
  vi.stubGlobal('document', { createElement: () => script, head: { append: vi.fn() } })
  try {
    const session = createDriveSession()
    const first = session.connect()
    vi.stubGlobal('window', { google: { accounts: { oauth2: { initTokenClient } } } })
    script.onload()
    await first
    expect(session.info.value).toContain('again')
    expect(session.error.value).toBe('')
    expect(initTokenClient).not.toHaveBeenCalled()
  } finally {
    vi.unstubAllEnvs()
  }
})

it('retains the original session when the chooser is canceled and ignores a late grant', async () => {
  const login = vi.fn(grant)
  const api = vi.fn(() => new FakeDrive('a'))
  const session = createDriveSession(login, api)
  await session.connect()
  const original = session.workspace.value
  const switching = session.connect()
  session.cancel()
  await switching
  expect(api).toHaveBeenCalledOnce()
  expect(session.workspace.value).toBe(original)
  session.disconnect()
})

it('ignores an unowned same-name folder during first discovery', async () => {
  const drive = new FakeDrive('a')
  const shared = drive.seedFolder('root', 'Dance Breakdown', false)
  const owned = drive.seedFolder('root', 'Dance Breakdown', true)
  const result = await discover(drive)
  expect(result.root.id).toBe(owned.id)
  expect(result.videos.parents).toEqual([owned.id])
  expect(drive.files.some(file => file.parents?.includes(shared.id))).toBe(false)
})

it.each(['cancel', 'denied', 'connected'])('handles expiry in the chooser followed by %s', async outcome => {
  vi.useFakeTimers()
  const login = vi.fn(grant)
  const api = vi.fn((_token: string, _signal: AbortSignal) => new FakeDrive('b'))
    .mockReturnValueOnce(new FakeDrive('a'))
  const session = createDriveSession(login, api)
  await session.connect()
  const previous = api.mock.calls[0][1]
  let finish!: () => void
  login.mockImplementationOnce(() => new Promise((resolve, reject) => {
    finish = () => outcome === 'denied' ? reject(new DriveError('Denied')) : resolve(grant())
  }))
  const switching = session.connect()
  expect(previous.aborted).toBe(false)
  await vi.advanceTimersByTimeAsync(10000)
  expect(previous.aborted).toBe(true)
  expect(session.workspace.value).toBeUndefined()
  expect(session.connecting.value).toBe(true)
  if (outcome === 'cancel') session.cancel()
  finish()
  await switching
  if (outcome === 'connected') {
    expect(session.workspace.value?.account.permissionId).toBe('b')
    expect(session.error.value).toBe('')
  } else {
    expect(session.workspace.value).toBeUndefined()
    expect(session.lapsed.value?.account).toBe('a')
    expect(session.error.value).toBe(outcome === 'denied' ? 'Denied' : '')
  }
  session.disconnect()
})

it('does not interpret a missing list or account endpoint as a missing folder', async () => {
  vi.stubGlobal('fetch', async () => new Response(null, { status: 404 }))
  const drive = googleDrive('test', new AbortController().signal)
  await expect(drive.account()).rejects.not.toBeInstanceOf(FolderUnavailable)
  await expect(drive.list('root')).rejects.not.toBeInstanceOf(FolderUnavailable)
})

it('removes unusable Google scripts before retrying sign-in', async () => {
  vi.stubEnv('VITE_DRIVE_CLIENT', 'client')
  vi.stubGlobal('window', {})
  const remove = vi.fn()
  const script = { onload: vi.fn(), remove }
  const append = vi.fn()
  vi.stubGlobal('document', { createElement: () => script, head: { append } })
  try {
    const session = createDriveSession()
    session.prepare()
    const first = session.connect()
    expect(append).toHaveBeenCalledOnce()
    script.onload()
    await first
    expect(session.error.value).toContain('failed to load')
    expect(remove).toHaveBeenCalledOnce()
    const retry = session.connect()
    expect(append).toHaveBeenCalledTimes(2)
    vi.stubGlobal('window', { google: { accounts: { oauth2: {} } } })
    script.onload()
    await retry
    expect(session.error.value).toBe('')
    expect(session.info.value).toContain('again')
  } finally {
    vi.unstubAllEnvs()
  }
})
