import { clear, createStore, getMany, setMany } from 'idb-keyval'
import { databaseName, pendingKey, settingsKey } from './storageKeys'
import type { Breakdown, LibraryEntry } from './types'

export interface LocalData {
  breakdowns: Breakdown[]
  library: LibraryEntry[]
}

export interface LocalStore {
  read(): Promise<{ data: Partial<LocalData>; recovered: boolean }>
  write(data: LocalData): Promise<void>
  writePendingSave(data: LocalData): void
  discardPendingSave(raw: string): void
  reset(): Promise<void>
}

// A valid pending save can still be exported if IndexedDB is unavailable.
export class PendingSaveRecovery extends Error {
  constructor(readonly raw: string, readonly data?: LocalData) {
    super(data ? 'Unable to read IndexedDB' : 'Invalid pending save')
  }
}

function parsePendingSave(raw: string): LocalData | undefined {
  try {
    const { plans, library } = JSON.parse(raw)
    if (Array.isArray(plans) && plans.every(item =>
      typeof item?.title === 'string' && Array.isArray(item.patterns)
      && item.patterns.every((segment: { title?: unknown } | null) => typeof segment?.title === 'string'))
      && Array.isArray(library) && library.every(item => typeof item?.name === 'string')) {
      return { breakdowns: plans, library }
    }
  } catch {
    // Preserve the original bytes for manual recovery, including truncated JSON.
  }
  return undefined
}

// Keep the original database, store and "plans" keys so existing Breakdowns stay accessible.
const objectStore = 'kv'
const plansKey = 'plans'
const libraryKey = 'library'

export function browserLocalStore(): LocalStore {
  let store: ReturnType<typeof createStore>
  const db = () => store ??= createStore(databaseName, objectStore)

  function discardPendingSave(raw: string) {
    // Another tab may have replaced this copy in the meantime.
    if (localStorage.getItem(pendingKey) === raw) localStorage.removeItem(pendingKey)
  }

  async function readSavedData() {
    try {
      return await getMany([plansKey, libraryKey], db())
    } catch (error) {
      const pending = localStorage.getItem(pendingKey)
      if (pending !== null) throw new PendingSaveRecovery(pending, parsePendingSave(pending))
      throw error
    }
  }

  return {
    async read() {
      const [plans, library] = await readSavedData()
      const pending = localStorage.getItem(pendingKey)
      if (pending !== null) {
        const data = parsePendingSave(pending)
        if (!data) throw new PendingSaveRecovery(pending)
        return { data, recovered: true }
      }
      if ((plans !== undefined && !Array.isArray(plans)) || (library !== undefined && !Array.isArray(library))) {
        throw Error('Invalid local data')
      }
      return { data: { breakdowns: plans, library }, recovered: false }
    },
    async write(data) {
      const pending = localStorage.getItem(pendingKey)
      await setMany([[plansKey, data.breakdowns], [libraryKey, data.library]], db())
      if (pending !== null) discardPendingSave(pending)
    },
    writePendingSave(data) {
      try {
        localStorage.setItem(pendingKey, JSON.stringify({ plans: data.breakdowns, library: data.library }))
      } catch {
        // IndexedDB may still succeed when the synchronous fallback is full.
      }
    },
    discardPendingSave,
    async reset() {
      await clear(db())
      localStorage.removeItem(pendingKey)
      localStorage.removeItem(settingsKey)
    },
  }
}
