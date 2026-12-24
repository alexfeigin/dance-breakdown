import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createDriveSession } from '../../composables/drive'
import { GrantExpired } from '../driveResponse'
import { rememberedAccount, rememberedToken } from '../rememberedGrant'
import { drivePrefix } from '../storageKeys'
import { FakeDrive } from './fakeDrive'

// Disconnect and account switches reach the other open tabs of a browser (#23).

const key = drivePrefix + 'session'
const hour = 3600
type Change = { key: string; newValue: string | null }
interface Tab { events: Change[]; hear(change: Change): void; show(): void; frozen: boolean }

let storage: Map<string, string>
let tabs: Tab[]
/** Every change to the remembered session, in order. */
let writes: Array<string | null>
beforeEach(() => {
  vi.useFakeTimers()
  storage = new Map()
  tabs = []
  writes = []
  const changed = (name: string, value: string | null) => {
    if (name !== key || (storage.get(name) ?? null) === value) return
    writes.push(value)
    // The writer hears it too, unlike in a browser. That must make no difference, except after its own Disconnect.
    for (const tab of tabs) tab.events.push({ key: name, newValue: value })
  }
  vi.stubGlobal('localStorage', {
    getItem: (name: string) => storage.get(name) ?? null,
    setItem: (name: string, value: string) => { changed(name, value); storage.set(name, value) },
    removeItem: (name: string) => { changed(name, null); storage.delete(name) },
  })
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function account(id: string) {
  const drive = new FakeDrive(id)
  vi.spyOn(drive, 'account').mockResolvedValue({ permissionId: id, emailAddress: id + '@example.test' })
  return drive
}
const drives: Record<string, FakeDrive> = {}
beforeEach(() => { Object.assign(drives, { a: account('a'), b: account('b'), c: account('c') }) })

/** Tokens are named after their account, such as `a` or `a2`. */
function open(...tokens: string[]) {
  let hear: Tab['hear'] = () => {}
  const page = Object.assign(new EventTarget(), { hidden: false })
  vi.stubGlobal('addEventListener', (_: string, listener: Tab['hear']) => { hear = listener })
  vi.stubGlobal('document', page)
  const login = vi.fn(async () => ({ access_token: tokens.shift()!, expires_in: hour }))
  const session = createDriveSession(login, token => {
    if (!drives[token[0]]) throw new GrantExpired()
    return drives[token[0]]
  })
  const tab: Tab = { events: [], hear, frozen: false, show: () => page.dispatchEvent(new Event('visibilitychange')) }
  tabs.push(tab)
  session.prepare()
  return Object.assign(session, { tab, login, shows: () => session.workspace.value?.account.permissionId })
}
/** Deliver what the tabs have not heard yet, until nothing happens any more. */
async function settle() {
  for (let round = 0; round < 20; round++) {
    await vi.advanceTimersByTimeAsync(1)
    for (const tab of tabs) if (!tab.frozen) for (const event of tab.events.splice(0)) tab.hear(event)
  }
  expect(tabs.filter(tab => !tab.frozen).flatMap(tab => tab.events)).toEqual([])
}
async function twoTabs(...tokens: string[]) {
  const first = open('a', ...tokens)
  await first.connect()
  await settle()
  const second = open('c')
  await settle()
  expect([first.shows(), second.shows()]).toEqual(['a', 'a'])
  return [first, second] as const
}
function held(id: string) {
  let answer!: () => void
  vi.mocked(drives[id].account).mockReturnValueOnce(new Promise(resolve => {
    answer = () => resolve({ permissionId: id, emailAddress: id + '@example.test' })
  }))
  return () => answer()
}
function expectNothing(session: ReturnType<typeof open>) {
  expect(session.workspace.value).toBeUndefined()
  expect(session.lapsed.value).toBeUndefined()
  expect(session.connecting.value).toBe(false)
  expect(session.error.value + session.info.value).toBe('')
}

it('Disconnect ends the session in the other tab, with its requests, and offers a first connection', async () => {
  const [first, second] = await twoTabs()
  const { signal } = second.workspace.value!
  void first.disconnect()
  await settle()
  expect(signal.aborted).toBe(true)
  expectNothing(first)
  expectNothing(second)
  expect(storage.has(key)).toBe(false)
  await second.connect()
  expect(second.login).toHaveBeenCalledWith(expect.any(AbortSignal), undefined)
})

it('Disconnect also ends what a tab shows without a connection', async () => {
  const [first, second] = await twoTabs()
  await vi.advanceTimersByTimeAsync(hour * 1000)
  await settle()
  expect(second.lapsed.value?.account).toBe('a')
  void first.disconnect()
  await settle()
  expectNothing(second)
})

it('Disconnect ends an attempt in another tab, in the chooser or while it connects', async () => {
  const [first, second] = await twoTabs()
  let choose!: (grant: { access_token: string; expires_in: number }) => void
  second.login.mockReturnValueOnce(new Promise(resolve => { choose = resolve }))
  const choosing = second.switchAccount()
  void first.disconnect()
  await settle()
  choose({ access_token: 'b', expires_in: hour })
  expect(await choosing).toBeUndefined()
  await settle()
  expectNothing(second)
  expect(storage.has(key)).toBe(false)

  const third = open('a')
  await third.connect()
  const fourth = open('b')
  await settle()
  const answer = held('b')
  const connecting = fourth.switchAccount()
  await settle()
  void third.disconnect()
  await settle()
  answer()
  expect(await connecting).toBeUndefined()
  expectNothing(fourth)
  expect(storage.has(key)).toBe(false)
})

it('an attempt that finishes before the tab hears of the Disconnect stores nothing', async () => {
  const [first] = await twoTabs()
  // A reload that is still connecting, and a click that is.
  const answer = held('a')
  const reload = open()
  const click = open('b')
  await vi.advanceTimersByTimeAsync(1)
  const answerClick = held('b')
  const clicked = click.switchAccount()
  await vi.advanceTimersByTimeAsync(1)
  void first.disconnect()
  writes.length = 0
  answer()
  answerClick()
  expect(await clicked).toBeUndefined()
  await vi.advanceTimersByTimeAsync(1)
  expect(writes).toEqual([])
  for (const tab of [reload, click]) expectNothing(tab)
  await settle()
})

it('a connection stored in the same moment as a Disconnect elsewhere is forgotten too', async () => {
  const [, second] = await twoTabs()
  second.login.mockResolvedValueOnce({ access_token: 'b', expires_in: hour })
  await second.switchAccount()
  // The removal came first, but this tab wrote before it could see it.
  second.tab.events.length = 0
  second.tab.hear({ key, newValue: null })
  expectNothing(second)
  expect(storage.has(key)).toBe(false)
})

it('a Disconnect heard late leaves a newer connection of another tab alone', async () => {
  const [first, second] = await twoTabs('b')
  second.tab.frozen = true
  void first.disconnect()
  first.tab.events.length = 0
  await first.connect()
  second.tab.frozen = false
  await settle()
  expectNothing(second)
  expect(first.shows()).toBe('b')
  expect(rememberedAccount()).toBe('b')
  expect(rememberedToken()).toMatchObject({ token: 'b' })
})

it('a switch takes the other tab to the new account without a popup, connected or not', async () => {
  const [first, second] = await twoTabs('b', 'a2')
  const old = second.workspace.value!
  await first.switchAccount()
  await settle()
  expect(old.signal.aborted).toBe(true)
  expect([first.shows(), second.shows()]).toEqual(['b', 'b'])
  expect(second.login).not.toHaveBeenCalled()

  await vi.advanceTimersByTimeAsync(hour * 1000)
  await settle()
  expect(second.lapsed.value?.account).toBe('b')
  await first.switchAccount()
  await settle()
  expect([first.shows(), second.shows()]).toEqual(['a', 'a'])
  expect(second.lapsed.value).toBeUndefined()
})

it('a switch whose account cannot be reached from the other tab never brings the old one back', async () => {
  const [first, second] = await twoTabs('b')
  await first.switchAccount()
  vi.mocked(drives.b.account).mockRejectedValueOnce(Error('offline'))
  await settle()
  expect(first.shows()).toBe('b')
  expect(second.workspace.value).toBeUndefined()
  expect(second.lapsed.value).toMatchObject({ account: 'b', email: 'b@example.test' })
  expect(second.error.value).toContain('Check your connection')
  // The connection is the other tab's, so it stays remembered. A reload here tries it again.
  expect(rememberedToken()).toMatchObject({ token: 'b' })
})

it('cancelling while following a switch keeps the remembered connection, and a token that Google rejects goes', async () => {
  for (const rejected of [false, true]) {
    storage.clear()
    tabs = []
    const [first, second] = await twoTabs('b')
    await first.switchAccount()
    if (rejected) vi.mocked(drives.b.account).mockRejectedValueOnce(new GrantExpired())
    else held('b')
    await settle()
    if (!rejected) second.cancel()
    expect(second.workspace.value).toBeUndefined()
    expect(second.lapsed.value?.account).toBe('b')
    expect(first.shows()).toBe('b')
    if (rejected) expect(rememberedToken()).toBeUndefined()
    else expect(rememberedToken()).toMatchObject({ token: 'b' })
  }
})

it('a switch replaces an attempt in the other tab, and its late answer changes nothing', async () => {
  const [first, second] = await twoTabs('b')
  const answer = held('c')
  const attempt = second.switchAccount()
  await settle()
  await first.switchAccount()
  await settle()
  answer()
  expect(await attempt).toBeUndefined()
  await settle()
  expect([first.shows(), second.shows()]).toEqual(['b', 'b'])
  expect(rememberedAccount()).toBe('b')
})

it('a tab still loading the old account never stores it over a switch', async () => {
  const [first] = await twoTabs('b')
  const answer = held('a')
  const loading = open()
  await vi.advanceTimersByTimeAsync(1)
  await first.switchAccount()
  writes.length = 0
  answer()
  await vi.advanceTimersByTimeAsync(1)
  expect(writes).toEqual([])
  await settle()
  expect([first.shows(), loading.shows()]).toEqual(['b', 'b'])
  // Following a switch writes nothing, so tabs never answer each other.
  expect(writes).toEqual([])
})

it('two tabs that switch at once end on the same account', async () => {
  const [first, second] = await twoTabs('b')
  await Promise.all([first.switchAccount(), second.switchAccount()])
  await settle()
  expect(first.shows()).toBe(rememberedAccount())
  expect(second.shows()).toBe(rememberedAccount())
})

it('an expiry, a renewal or a rejected token in one tab leaves the other tab as it is', async () => {
  const [first, second] = await twoTabs('a2')
  const { value } = second.workspace
  // A renewal: the old token is forgotten first, then the new one stored.
  await first.connect()
  await settle()
  expect(second.workspace.value).toBe(value)
  await vi.advanceTimersByTimeAsync((hour - 5) * 1000)
  first.cancel()
  storage.set(key, JSON.stringify({ account: 'a', hint: 'a@example.test' }))
  second.tab.hear({ key, newValue: storage.get(key)! })
  expect(second.workspace.value).toBe(value)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(second.lapsed.value).toMatchObject({ account: 'a', email: 'a@example.test' })
  // Renewed elsewhere, this tab still waits for its own Reconnect (#37).
  storage.set(key, JSON.stringify({ token: 'a3', expiresAt: Date.now() + hour * 1000, account: 'a' }))
  second.tab.hear({ key, newValue: storage.get(key)! })
  await settle()
  expect(second.workspace.value).toBeUndefined()
  expect(second.lapsed.value?.account).toBe('a')
})

it('a tab without an account does not take one that another tab connects', async () => {
  const idle = open()
  const other = open('a')
  await other.connect()
  await settle()
  expectNothing(idle)
})

it('a page that was suspended catches up when it returns to the screen', async () => {
  const [first, second] = await twoTabs('b')
  await first.switchAccount()
  second.tab.events.length = 0
  second.tab.show()
  await vi.advanceTimersByTimeAsync(1)
  expect(second.shows()).toBe('b')
  void first.disconnect()
  second.tab.events.length = 0
  second.tab.show()
  expectNothing(second)
})

// Google's window hides the page, so it returns to the screen in the middle of every sign-in.
for (const during of ['chooser', 'discovery'] as const) {
  for (const ended of ['its own Disconnect', 'a connection it had to forget'] as const) {
    it('after ' + ended + ', returning to the screen in the ' + during + ' keeps the new sign-in', async () => {
      const [, second] = await twoTabs()
      if (ended === 'its own Disconnect') void second.disconnect()
      else second.tab.hear({ key, newValue: null })
      // A browser never sends a tab its own changes.
      second.tab.events.length = 0
      expectNothing(second)

      let choose!: (grant: { access_token: string; expires_in: number }) => void
      second.login.mockReturnValueOnce(new Promise(resolve => { choose = resolve }))
      const answer = held('b')
      const connected = second.connect()
      if (during === 'chooser') second.tab.show()
      choose({ access_token: 'b', expires_in: hour })
      await vi.advanceTimersByTimeAsync(1)
      if (during === 'discovery') second.tab.show()
      answer()
      expect((await connected)?.account.permissionId).toBe('b')
      expect(second.shows()).toBe('b')
      expect(rememberedAccount()).toBe('b')
    })
  }
}

it('without browser storage, returning to the screen keeps the connection', async () => {
  const blocked = (name: string) => {
    if (name === key) throw Error('blocked')
    return null
  }
  vi.stubGlobal('localStorage', { getItem: blocked, setItem: blocked, removeItem: blocked })
  const session = open('a')
  await session.connect()
  session.tab.show()
  expect(session.shows()).toBe('a')
})
