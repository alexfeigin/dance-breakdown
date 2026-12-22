import { clear, createStore, getMany, setMany, update } from 'idb-keyval'
import { databaseName, pendingKey, settingsKey } from './storageKeys'
import type { Breakdown, LibraryEntry } from './types'

export interface LocalData {
  breakdowns: Breakdown[]
  library: LibraryEntry[]
}

export interface LocalStore {
  read(): Promise<{ data: Partial<LocalData>; recovered: boolean }>
  write(data: LocalData): Promise<void>
  /** Whether the copy was written. Storage can be full. */
  writePendingSave(data: LocalData): boolean
  discardPendingSave(raw: string): void
  removeSaved(plan: Breakdown, stillCurrent: () => boolean): Promise<void>
  reset(): Promise<void>
}

// A valid pending save can still be exported if IndexedDB is unavailable.
export class PendingSaveRecovery extends Error {
  constructor(readonly raw: string, readonly data?: LocalData, options?: ErrorOptions) {
    super(data ? 'Unable to read IndexedDB' : 'Invalid pending save', options)
  }
}

// Legacy plans predate song, bpm and slug. Their IDs and annotations are required.
function validPlans(plans: unknown) {
  return Array.isArray(plans) && plans.every((plan: Breakdown) =>
    typeof plan?.id === 'string' && typeof plan.title === 'string' && typeof plan.description === 'string'
    && (plan.slug == null || typeof plan.slug === 'string')
    && (plan.song == null || typeof plan.song === 'string')
    && Array.isArray(plan.patterns) && plan.patterns.every(segment =>
      typeof segment?.id === 'string' && typeof segment.title === 'string'
      && typeof segment.notes === 'string' && typeof segment.leaders === 'string'
      && typeof segment.followers === 'string' && (segment.timestamp === null || Number.isFinite(segment.timestamp))))
}

function validLibrary(library: unknown) {
  return Array.isArray(library) && library.every(item => typeof item?.id === 'string' && typeof item.name === 'string')
}

function parsePendingSave(raw: string): LocalData | undefined {
  try {
    const { plans, library } = JSON.parse(raw)
    if (validPlans(plans) && validLibrary(library)) {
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
  // Only acknowledge a snapshot this tab recovered or wrote.
  let pendingSnapshot: string | undefined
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
      if (pending !== null) throw new PendingSaveRecovery(pending, parsePendingSave(pending), { cause: error })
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
        pendingSnapshot = pending
        return { data, recovered: true }
      }
      if ((plans !== undefined && !validPlans(plans)) || (library !== undefined && !validLibrary(library))) {
        throw Error('Invalid local data')
      }
      return { data: { breakdowns: plans, library }, recovered: false }
    },
    async write(data) {
      const pending = pendingSnapshot
      await setMany([[plansKey, data.breakdowns], [libraryKey, data.library]], db())
      if (pending !== undefined && pending === pendingSnapshot) {
        discardPendingSave(pending)
        pendingSnapshot = undefined
      }
    },
    writePendingSave(data) {
      try {
        const raw = JSON.stringify({ plans: data.breakdowns, library: data.library })
        localStorage.setItem(pendingKey, raw)
        pendingSnapshot = raw
        return true
      } catch {
        // IndexedDB may still succeed when the synchronous fallback is full.
        return false
      }
    },
    discardPendingSave,
    async removeSaved(plan, stillCurrent) {
      await update<Breakdown[]>(plansKey, plans => {
        const index = plans?.findIndex(item => item.id === plan.id) ?? -1
        if (!plans || index < 0 || JSON.stringify(plans[index]) !== JSON.stringify(plan)
          || localStorage.getItem(pendingKey) !== null || !stillCurrent()) {
          throw Error('Local revision changed')
        }
        return plans.filter((_, i) => i !== index)
      }, db())
    },
    async reset() {
      await clear(db())
      localStorage.removeItem(pendingKey)
      localStorage.removeItem(settingsKey)
    },
  }
}
