import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createDriveSession } from '../../composables/drive'
import { DriveError, driveExpiredMessage } from '../drive'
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
    if (!drives[token]) throw new DriveError(driveExpiredMessage)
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
  expect(session.error.value).toBe(driveExpiredMessage)
  expect(rememberedToken()).toBeUndefined()
  expect(rememberedHint()).toBe('a@example.test')

  const later = await reload({ 'token-a': a })
  expect(later.session.workspace.value).toBeUndefined()
  expect(later.session.connecting.value).toBe(false)
  expect(later.session.error.value).toBe('')
  await later.session.connect()
  expect(later.login).toHaveBeenCalledWith(expect.any(AbortSignal), 'a@example.test')
})

it('explains a token that expired while the app was closed, without using it', async () => {
  const a = account('a')
  await createDriveSession(vi.fn(grant('token-a', 90)), () => a).connect()
  // Closed past the one-minute margin before expiry, before the expiry timer could fire.
  vi.setSystemTime(Date.now() + 31_000)
  const { session, api } = await reload({ 'token-a': a })
  expect(api).not.toHaveBeenCalled()
  expect(session.workspace.value).toBeUndefined()
  expect(session.error.value).toBe(driveExpiredMessage)
  expect(rememberedToken()).toBeUndefined()
  expect(rememberedHint()).toBe('a@example.test')
})

it('hides a rejected remembered token, shows the expiry and keeps only the hint', async () => {
  const a = account('a')
  await createDriveSession(vi.fn(grant('token-a')), () => a).connect()
  const { session } = await reload({})
  expect(session.workspace.value).toBeUndefined()
  expect(session.error.value).toBe(driveExpiredMessage)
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
