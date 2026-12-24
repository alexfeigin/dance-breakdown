import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createDriveSession } from '../../composables/drive'
import { googleDrive } from '../drive'
import { GrantExpired } from '../driveResponse'
import { rememberedHint, rememberedToken } from '../rememberedGrant'
import { FakeDrive } from './fakeDrive'

let storage: Map<string, string>
beforeEach(() => {
  vi.useFakeTimers()
  storage = new Map()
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

const hour = 3600
const token = () => { const value = rememberedToken(); return value === 'expired' ? undefined : value }
function account(id: string) {
  const drive = new FakeDrive(id)
  vi.spyOn(drive, 'account').mockResolvedValue({ permissionId: id, emailAddress: id + '@example.test' })
  return drive
}
function grant(token: string, expires = hour) {
  return async () => ({ access_token: token, expires_in: expires })
}
/** A new page load: a fresh session reading the same browser storage. */
async function reload(drives: Record<string, FakeDrive>) {
  const login = vi.fn(grant('fresh'))
  const api = vi.fn((token: string) => {
    if (!drives[token]) throw new GrantExpired()
    return drives[token]
  })
  const session = createDriveSession(login, api)
  session.prepare()
  await vi.advanceTimersByTimeAsync(1)
  return { session, login, api }
}

it('restores the same account after a reload without a popup, until the token expires', async () => {
  const a = account('a')
  const first = createDriveSession(vi.fn(grant('token-a')), () => a)
  await first.connect()
  expect(token()?.account).toBe('a')

  const { session, login } = await reload({ 'token-a': a })
  expect(session.workspace.value?.account.permissionId).toBe('a')
  expect(login).not.toHaveBeenCalled()

  // The restored grant keeps the original expiry.
  await vi.advanceTimersByTimeAsync(hour * 1000)
  expect(session.workspace.value).toBeUndefined()
  expect(session.error.value).toBe('')
  expect(session.lapsed.value).toMatchObject({ account: 'a', email: 'a@example.test' })
  expect(rememberedToken()).toBeUndefined()
  expect(rememberedHint()).toBe('a@example.test')

  const later = await reload({ 'token-a': a })
  expect(later.session.workspace.value).toBeUndefined()
  expect(later.session.connecting.value).toBe(false)
  expect(later.session.error.value).toBe('')
  await later.session.connect()
  expect(later.login).toHaveBeenCalledWith(expect.any(AbortSignal), 'a@example.test')
})

it('offers to reconnect after a token expired while the app was closed, without using it', async () => {
  const a = account('a')
  await createDriveSession(vi.fn(grant('token-a', 90)), () => a).connect()
  // Closed past the one-minute margin before expiry, before the expiry timer could fire.
  vi.setSystemTime(Date.now() + 31_000)
  const { session, api } = await reload({ 'token-a': a })
  expect(api).not.toHaveBeenCalled()
  expect(session.workspace.value).toBeUndefined()
  expect(session.error.value).toBe('')
  expect(session.lapsed.value).toMatchObject({ account: 'a', email: 'a@example.test' })
  expect(rememberedToken()).toBeUndefined()
  expect(rememberedHint()).toBe('a@example.test')
})

it('treats a rejected remembered token as an ordinary expiry and keeps only the account', async () => {
  const a = account('a')
  await createDriveSession(vi.fn(grant('token-a')), () => a).connect()
  const { session } = await reload({})
  expect(session.workspace.value).toBeUndefined()
  expect(session.error.value).toBe('')
  expect(session.lapsed.value).toMatchObject({ account: 'a', email: 'a@example.test' })
  expect(rememberedToken()).toBeUndefined()
  expect(rememberedHint()).toBe('a@example.test')
})

it('switching shows the chooser and remembers the new account; disconnect forgets everything', async () => {
  const a = account('a')
  const b = account('b')
  const login = vi.fn(grant('token-a'))
  const session = createDriveSession(login, token => token === 'token-a' ? a : b)
  await session.connect()
  expect(login).toHaveBeenLastCalledWith(expect.any(AbortSignal), undefined)
  login.mockImplementationOnce(grant('token-b'))
  await session.connect()
  expect(login).toHaveBeenLastCalledWith(expect.any(AbortSignal), undefined)
  expect(token()?.account).toBe('b')
  expect((await reload({ 'token-b': b })).session.workspace.value?.account.permissionId).toBe('b')

  session.disconnect()
  expect([...storage.keys()].filter(key => key.endsWith(':drive:session'))).toEqual([])
  expect(rememberedToken()).toBeUndefined()
  expect(rememberedHint()).toBeUndefined()
  const after = await reload({ 'token-b': b })
  expect(after.session.workspace.value).toBeUndefined()
  await after.session.connect()
  expect(after.login).toHaveBeenCalledWith(expect.any(AbortSignal), undefined)
})

it('a superseded or cancelled attempt never writes the remembered grant', async () => {
  const a = account('a')
  const b = account('b')
  let finish!: (value: { permissionId: string; emailAddress: string }) => void
  vi.mocked(a.account).mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  const login = vi.fn(grant('token-a')).mockImplementationOnce(grant('token-a')).mockImplementationOnce(grant('token-b'))
  const session = createDriveSession(login, token => token === 'token-a' ? a : b)
  const late = session.connect()
  await vi.advanceTimersByTimeAsync(1)
  await session.connect()
  finish({ permissionId: 'a', emailAddress: 'a@example.test' })
  await late
  expect(token()?.account).toBe('b')

  // Cancelling a discovery ends its grant, so nothing is left to restore.
  vi.mocked(a.account).mockReturnValueOnce(new Promise(() => {}))
  login.mockImplementationOnce(grant('token-a'))
  // The account request never answers, so the attempt is abandoned rather than awaited.
  void session.connect()
  await vi.advanceTimersByTimeAsync(1)
  session.cancel()
  expect(rememberedToken()).toBeUndefined()
  expect((await reload({ 'token-a': a, 'token-b': b })).session.workspace.value).toBeUndefined()
})

it('a remembered session that cannot be read or written never blocks sign-in', async () => {
  const blocked = (key: string) => {
    if (key.endsWith(':drive:session')) throw Error('blocked')
  }
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => { blocked(key); return storage.get(key) ?? null },
    setItem: (key: string, value: string) => { blocked(key); storage.set(key, value) },
    removeItem: (key: string) => { blocked(key); storage.delete(key) },
  })
  const a = account('a')
  const session = createDriveSession(vi.fn(grant('token-a')), () => a)
  session.prepare()
  await session.connect()
  expect(session.workspace.value?.account.permissionId).toBe('a')
  session.disconnect()
  expect(session.error.value).toBe('')
})

/** A Drive whose token Google rejects from now on, on every request. */
function rejecting(drive: FakeDrive) {
  return (_token: string, _signal: AbortSignal, rejected?: () => void) => Object.assign(drive, { reject: rejected })
}

it('a token that Google rejects before its time ends the connection like an expiry', async () => {
  const a = account('a')
  const session = createDriveSession(vi.fn(grant('token-a')), rejecting(a))
  const opened = await session.connect()
  expect(opened).toBe(session.workspace.value)
  ;(a as unknown as { reject(): void }).reject()
  expect(session.workspace.value).toBeUndefined()
  expect(session.lapsed.value?.view).toBe(opened)
  expect(opened!.signal.aborted).toBe(true)
  expect(session.error.value).toBe('')
  expect(rememberedToken()).toBeUndefined()
})

it('reports a rejected token from every kind of request, and no other failure', async () => {
  const signal = new AbortController().signal
  for (const status of [401, 403, 404, 500]) {
    vi.stubGlobal('fetch', async () => new Response('{}', { status }))
    const rejected = vi.fn()
    const drive = googleDrive('token', signal, rejected)
    for (const request of [() => drive.account(), () => drive.metadata({ id: 'x' }, signal)]) {
      await expect(request()).rejects.toThrow()
    }
    expect(rejected).toHaveBeenCalledTimes(status === 401 ? 2 : 0)
  }
})

it('ends the connection when the page returns after its time, although the timer stood still', async () => {
  const page = new EventTarget()
  vi.stubGlobal('document', page)
  const session = createDriveSession(vi.fn(grant('token-a')), () => account('a'))
  await session.connect()
  page.dispatchEvent(new Event('visibilitychange'))
  expect(session.workspace.value).toBeDefined()
  vi.setSystemTime(Date.now() + hour * 1000)
  expect(session.workspace.value).toBeDefined()
  page.dispatchEvent(new Event('visibilitychange'))
  expect(session.workspace.value).toBeUndefined()
  expect(session.lapsed.value?.account).toBe('a')
})

it('connect resolves to nothing when it was cancelled, failed or superseded', async () => {
  const login = vi.fn(grant('token-a'))
  const session = createDriveSession(login, () => account('a'))
  login.mockRejectedValueOnce(Error('closed'))
  expect(await session.connect()).toBeUndefined()
  const cancelled = session.connect()
  session.cancel()
  expect(await cancelled).toBeUndefined()
  const superseded = session.connect()
  const last = session.connect()
  expect(await superseded).toBeUndefined()
  expect(await last).toBe(session.workspace.value)
})

it('after expiry connecting suggests the account, and switching always shows the chooser', async () => {
  const login = vi.fn(grant('token-a'))
  const session = createDriveSession(login, () => account('a'))
  await session.connect()
  await vi.advanceTimersByTimeAsync(hour * 1000)
  login.mockRejectedValue(Error('closed'))
  await session.connect()
  expect(login).toHaveBeenLastCalledWith(expect.any(AbortSignal), 'a@example.test')
  await session.switchAccount()
  expect(login).toHaveBeenLastCalledWith(expect.any(AbortSignal), undefined)
  await session.disconnect()
  expect(session.lapsed.value).toBeUndefined()
})

it('a tab that expires late keeps the newer connection another tab has remembered', async () => {
  const a = account('a')
  const first = createDriveSession(vi.fn(grant('token-a', 60)), () => a)
  await first.connect()
  const second = createDriveSession(vi.fn(grant('token-new')), () => a)
  await second.connect()
  await vi.advanceTimersByTimeAsync(61_000)
  expect(first.workspace.value).toBeUndefined()
  expect(token()?.token).toBe('token-new')
})
