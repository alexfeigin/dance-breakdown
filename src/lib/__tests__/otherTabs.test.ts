import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createDriveSession } from '../../composables/driveSession'
import { GrantExpired } from '../drive/driveErrors'
import { rememberedAccount, rememberedToken } from '../drive/rememberedGrant'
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
    if (!drives[token()[0]]) throw new GrantExpired()
    return drives[token()[0]]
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

  // One that finishes before the tab hears of it stores nothing.
  const fifth = open('a')
  await fifth.connect()
  const sixth = open('b')
  await settle()
  const late = held('b')
  const finishing = sixth.switchAccount()
  await vi.advanceTimersByTimeAsync(1)
  void fifth.disconnect()
  writes.length = 0
  late()
  expect(await finishing).toBeUndefined()
  expect(writes).toEqual([])
  await settle()

  // Nor does a renewal of a connection that was about to expire, or had, also after a switch.
  for (const end of ['disconnect', 'switchAccount'] as const) for (const left of [60, -60]) {
    const other = open('a', 'b')
    await other.connect()
    const renewing = open('a2')
    await settle()
    await vi.advanceTimersByTimeAsync((hour - left) * 1000)
    other.tab.frozen = renewing.tab.frozen = true
    const renewed = held('a')
    renewing.renew()
    await vi.advanceTimersByTimeAsync(1)
    await other[end]()
    const kept = storage.get(key)
    renewed()
    await vi.advanceTimersByTimeAsync(1)
    expect(storage.get(key)).toBe(kept)
    other.tab.frozen = renewing.tab.frozen = false
    await settle()
    expect(renewing.shows()).toBe(end === 'disconnect' ? undefined : 'b')
    await other.disconnect()
    await settle()
  }

  // One that was stored in the same moment is forgotten.
  const seventh = open('a')
  await seventh.connect()
  seventh.tab.events.length = 0
  seventh.tab.hear({ key, newValue: null })
  expectNothing(seventh)
  expect(storage.has(key)).toBe(false)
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

  // A page that was suspended heard nothing. It catches up when it returns to the screen.
  first.login.mockResolvedValueOnce({ access_token: 'c', expires_in: hour })
  await first.switchAccount()
  second.tab.events.length = 0
  second.tab.show()
  await vi.advanceTimersByTimeAsync(1)
  expect(second.shows()).toBe('c')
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
