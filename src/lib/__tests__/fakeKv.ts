import { vi } from 'vitest'
import type { Transact } from '../kv'
import type { StoredRecord } from '../localRecords'
import type { Breakdown, LibraryEntry } from '../types'

/**
 * `openKv` over a Map that every module instance shares, like tabs share a
 * database. Transactions run one at a time. Replace `commit` to hold or fail one
 * after it was computed, and `read` to fail before anything is seen.
 */
export const db = new Map<string, unknown>()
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
  crash()
}

export function openKv(): Transact {
  const page = pages
  const alive = () => page === pages ? undefined : new Promise<never>(() => {})
  return <T>(change: (values: Map<string, unknown>) => T) => {
    if (page !== pages) return new Promise(() => {})
    const turn = queue.then(async () => {
      await read()
      await alive()
      const before = new Map([...db].map(([key, value]) => [key, structuredClone(value)]))
      const values = new Map(before)
      const result = structuredClone(change(values))
      const changed = [...values].filter(([key, value]) => before.get(key) !== value)
      const deleted = [...before.keys()].filter(key => !values.has(key))
      if (changed.length || deleted.length) await commit()
      await alive()
      changed.forEach(([key, value]) => db.set(key, structuredClone(value)))
      deleted.forEach(key => db.delete(key))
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
export const storedEntries = () => records<LibraryEntry>('move:')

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
export const pendingKeys = (items: Map<string, string>) => [...items.keys()].filter(key => key.startsWith('wcs-sequence-planner:pending'))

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
