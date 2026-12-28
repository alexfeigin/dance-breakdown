import { vi } from 'vitest'
import type { Transact } from '../kv'
import type { Choice } from '../local/localChoices'
import type { StoredRecord } from '../local/localRecords'
import { workDatabase } from '../storageKeys'
import type { Breakdown, Move } from '../breakdown/types'

/**
 * `openKv` over a Map that every module instance shares, like tabs share a
 * database. Transactions run one at a time. Replace `commit` to hold or fail one
 * after it was computed, and `read` to fail before anything is seen.
 */
export const db = new Map<string, unknown>()
/** The records of unfinished work, which the app keeps in a database of their own. */
export const workDb = new Map<string, unknown>()
export const read = vi.fn(async () => {})
export const commit = vi.fn(async () => {})
let queue: Promise<unknown> = Promise.resolve()
let pages = 0

/** Every open page dies. Their transactions that did not commit yet never will. */
export function crash() {
  pages++
  queue = Promise.resolve()
  read.mockReset().mockImplementation(async () => {})
  commit.mockReset().mockImplementation(async () => {})
}

export function resetKv() {
  db.clear()
  workDb.clear()
  crash()
}

export function openKv(database?: string): Transact {
  const stored = database === workDatabase ? workDb : db
  const page = pages
  const alive = () => page === pages ? undefined : new Promise<never>(() => {})
  return <T>(change: (values: Map<string, unknown>) => T) => {
    if (page !== pages) return new Promise(() => {})
    const turn = queue.then(async () => {
      await read()
      await alive()
      const before = new Map([...stored].map(([key, value]) => [key, structuredClone(value)]))
      const values = new Map(before)
      const result = structuredClone(change(values))
      const changed = [...values].filter(([key, value]) => before.get(key) !== value)
      const deleted = [...before.keys()].filter(key => !values.has(key))
      if (changed.length || deleted.length) await commit()
      await alive()
      changed.forEach(([key, value]) => stored.set(key, structuredClone(value)))
      deleted.forEach(key => stored.delete(key))
      return { result, wrote: !!(changed.length || deleted.length) }
    })
    queue = turn.catch(() => {})
    return turn
  }
}

function records<T>(prefix: string) {
  return [...db].filter(([key]) => key.startsWith(prefix)).map(([, value]) => value as StoredRecord<T>)
    .sort((a, b) => a.position - b.position).map(record => record.value)
}
export const storedBreakdowns = () => records<Breakdown>('breakdown:')
/** The versions that wait for the user's choice. */
export const waitingVersions = () => [...db].flatMap(([key, value]) => key.startsWith('choice:') ? [(value as Choice).record.value] : [])
export const storedEntries = () => records<Move>('move:')

/** localStorage backed by a Map that tests can read and change directly. */
export function fakeStorage(items = new Map<string, string>()) {
  const storage = {
    items,
    get length() { return items.size },
    key: (index: number) => [...items.keys()][index] ?? null,
    getItem: vi.fn((key: string) => items.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => { items.set(key, value) }),
    removeItem: vi.fn((key: string) => { items.delete(key) }),
  }
  vi.stubGlobal('localStorage', storage)
  return storage
}

/** Events a tab hears. Each tab gets its own window and document, so one can hide without the other. */
export function fakePage() {
  const page = {
    window: new EventTarget(),
    document: Object.assign(new EventTarget(), { visibilityState: 'visible', createElement: vi.fn() }),
    use() {
      vi.stubGlobal('window', page.window)
      vi.stubGlobal('document', page.document)
    },
    hide() {
      page.document.visibilityState = 'hidden'
      page.window.dispatchEvent(new Event('pagehide'))
    },
    show() {
      page.document.visibilityState = 'visible'
      page.document.dispatchEvent(new Event('visibilitychange'))
    },
  }
  page.use()
  return page
}
