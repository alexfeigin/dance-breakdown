import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createDriveSession } from '../../composables/driveSession'
import { GrantExpired } from '../drive/driveErrors'
import { SignInClosed } from '../drive/googleAuth'
import { rememberedToken } from '../drive/rememberedGrant'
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
  const api = vi.fn((token: () => string) => {
    if (!drives[token()]) throw new GrantExpired()
    return drives[token()]
  })
  const session = createDriveSession(login, api)
  session.prepare()
  await vi.advanceTimersByTimeAsync(1)
  return { session, login, api }
}

it('a superseded or cancelled attempt never writes the remembered grant', async () => {
  const a = account('a')
  const b = account('b')
  let finish!: (value: { permissionId: string; emailAddress: string }) => void
  vi.mocked(a.account).mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  const login = vi.fn(grant('token-a')).mockImplementationOnce(grant('token-a')).mockImplementationOnce(grant('token-b'))
  const session = createDriveSession(login, token => token() === 'token-a' ? a : b)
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

/** A Drive whose token Google rejects from now on, on every request. */
function rejecting(drive: FakeDrive) {
  return (token: () => string, _signal: AbortSignal, rejected?: (token: string) => void) => {
    const first = token()
    return Object.assign(drive, { reject: () => rejected?.(first) })
  }
}

it('a token that Google rejects, or that ran out during sleep, ends the connection like an expiry', async () => {
  const a = account('a')
  const login = vi.fn(grant('token-a'))
  const session = createDriveSession(login, rejecting(a))
  const opened = await session.connect()
  expect(opened).toBe(session.workspace.value)
  // What a closed chooser said has no place beside Reconnect.
  login.mockRejectedValueOnce(new SignInClosed('Closed'))
  await session.switchAccount()
  expect(session.info.value).toBe('Closed')
  ;(a as unknown as { reject(): void }).reject()
  expect(session.workspace.value).toBeUndefined()
  expect(session.lapsed.value?.view).toBe(opened)
  expect(opened!.signal.aborted).toBe(true)
  expect(session.error.value).toBe('')
  expect(session.info.value).toBe('')
  expect(rememberedToken()).toBeUndefined()

  // The timer stands still while the device sleeps, so the time is checked when the page returns.
  const page = new EventTarget()
  vi.stubGlobal('document', page)
  const asleep = createDriveSession(grant('token-a'), () => a)
  await asleep.connect()
  page.dispatchEvent(new Event('visibilitychange'))
  expect(asleep.workspace.value).toBeDefined()
  vi.setSystemTime(Date.now() + hour * 1000)
  expect(asleep.workspace.value).toBeDefined()
  page.dispatchEvent(new Event('visibilitychange'))
  expect(asleep.workspace.value).toBeUndefined()
  expect(asleep.lapsed.value?.account).toBe('a')
})

it('a renewal is for the same account, is tried once until the user reconnects, and stops at Disconnect', async () => {
  const drives: Record<string, FakeDrive> = { theirs: account('b') }
  drives.first = drives.second = drives.third = account('a')
  const login = vi.fn(grant('first'))
  let current!: () => string
  const session = createDriveSession(login, token => {
    current = token
    if (!drives[token()]) throw new GrantExpired()
    return drives[token()]
  })
  const click = async () => {
    session.renew()
    await vi.advanceTimersByTimeAsync(1)
  }
  await click()
  expect(login, 'nobody was connected').not.toHaveBeenCalled()
  await session.connect()
  let shown = session.workspace.value
  let used = current
  await click()
  expect(login, 'there is plenty of time left').toHaveBeenCalledOnce()

  // Just before the end, the same connection goes on with a new token, but never with another account's.
  await vi.advanceTimersByTimeAsync((hour - 200) * 1000)
  login.mockImplementationOnce(grant('theirs'))
  await click()
  expect(session.workspace.value).toBe(shown)
  expect(used()).toBe('first')
  expect(token()?.token).toBe('first')
  await session.connect()
  shown = session.workspace.value
  used = current
  await vi.advanceTimersByTimeAsync((hour - 200) * 1000)
  login.mockImplementationOnce(grant('second'))
  await click()
  expect(session.workspace.value).toBe(shown)
  expect(shown!.signal.aborted).toBe(false)
  expect(used()).toBe('second')
  expect(token()?.token).toBe('second')
  await vi.advanceTimersByTimeAsync(300 * 1000)
  expect(session.workspace.value).toBe(shown)

  // Google's window can be used for another account. Nothing of that one is shown or remembered.
  await vi.advanceTimersByTimeAsync(hour * 1000)
  expect(session.lapsed.value?.account).toBe('a')
  login.mockImplementationOnce(grant('theirs'))
  await click()
  expect(session.workspace.value).toBeUndefined()
  expect(session.lapsed.value?.account).toBe('a')
  expect(session.info.value).toContain('another account')
  expect(token()).toBeUndefined()
  // One attempt is enough. After that it is the button's turn, and then the next expiry gets a new one.
  const tries = login.mock.calls.length
  await click()
  expect(login).toHaveBeenCalledTimes(tries)
  login.mockImplementationOnce(grant('first'))
  await session.connect()
  await vi.advanceTimersByTimeAsync(hour * 1000)
  login.mockRejectedValueOnce(new SignInClosed('Closed'))
  await click()
  expect(login).toHaveBeenCalledTimes(tries + 2)
  await click()
  expect(login).toHaveBeenCalledTimes(tries + 2)
  expect(session.info.value).toContain('Choose Reconnect')

  // The button opens it, and the click that cancels or closes that doesn't open another.
  login.mockReturnValueOnce(new Promise(() => {}))
  void session.connect()
  session.cancel()
  await click()
  expect(login).toHaveBeenCalledTimes(tries + 3)

  // What another tab got for the same account needs no window.
  await session.connect()
  await vi.advanceTimersByTimeAsync(hour * 1000)
  const elsewhere = createDriveSession(grant('third'), () => drives.third)
  await elsewhere.connect()
  const before = login.mock.calls.length
  await click()
  expect(login).toHaveBeenCalledTimes(before)
  expect(session.workspace.value?.account.permissionId).toBe('a')

  session.disconnect()
  await click()
  expect(login).toHaveBeenCalledTimes(before)
  expect(session.workspace.value).toBeUndefined()
})

it('sign-in recovers from blocked storage and a script that failed to load', async () => {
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

  vi.stubEnv('VITE_DRIVE_CLIENT', 'client')
  vi.stubGlobal('window', {})
  const remove = vi.fn()
  const initTokenClient = vi.fn()
  const script = { onload: vi.fn(), remove }
  const append = vi.fn()
  vi.stubGlobal('document', { createElement: () => script, head: { append } })
  try {
    const second = createDriveSession()
    second.prepare()
    const first = second.connect()
    expect(append).toHaveBeenCalledOnce()
    script.onload()
    await first
    expect(second.error.value).toContain('failed to load')
    expect(remove).toHaveBeenCalledOnce()
    const retry = second.connect()
    expect(append).toHaveBeenCalledTimes(2)
    vi.stubGlobal('window', { google: { accounts: { oauth2: { initTokenClient } } } })
    script.onload()
    await retry
    expect(second.error.value).toBe('')
    expect(second.info.value).toContain('again')
    // The click is over, so a popup would be blocked.
    expect(initTokenClient).not.toHaveBeenCalled()
  } finally {
    vi.unstubAllEnvs()
  }
})
