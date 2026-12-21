import { clear, createStore, getMany, setMany } from 'idb-keyval'
import { databaseName, pendingKey, settingsKey } from './storageKeys'
import type { Breakdown, LibraryEntry } from './types'

export interface LocalData {
  breakdowns: Breakdown[]
  library: LibraryEntry[]
}

export interface WorkspaceStorage {
  read(): Promise<{ data: Partial<LocalData>; recovered: boolean }>
  write(data: LocalData): Promise<void>
  checkpoint(data: LocalData): void
  reset(): Promise<void>
}

export class InvalidCheckpoint extends Error {
  constructor(readonly raw: string) {
    super('Invalid pending save')
  }

  discard() {
    // Another tab may have replaced the damaged copy in the meantime.
    if (localStorage.getItem(pendingKey) === this.raw) localStorage.removeItem(pendingKey)
  }
}

function parseCheckpoint(raw: string): LocalData {
  try {
    const { plans, library } = JSON.parse(raw)
    if (Array.isArray(plans) && plans.every(item => typeof item?.title === 'string' && Array.isArray(item.patterns))
      && Array.isArray(library) && library.every(item => typeof item?.name === 'string')) {
      return { breakdowns: plans, library }
    }
  } catch {
    // Preserve the original bytes for recovery, including truncated JSON.
  }
  throw new InvalidCheckpoint(raw)
}

// Keep the original database, store and "plans" keys so existing Breakdowns stay accessible.
export function browserWorkspaceStorage(): WorkspaceStorage {
  let store: ReturnType<typeof createStore>
  const db = () => store ??= createStore(databaseName, 'kv')
  return {
    async read() {
      const [plans, library] = await getMany(['plans', 'library'], db())
      const pending = localStorage.getItem(pendingKey)
      if (pending !== null) {
        return { data: parseCheckpoint(pending), recovered: true }
      }
      if ((plans !== undefined && !Array.isArray(plans)) || (library !== undefined && !Array.isArray(library))) {
        throw Error('Invalid local workspace')
      }
      return { data: { breakdowns: plans, library }, recovered: false }
    },
    async write(data) {
      const pending = localStorage.getItem(pendingKey)
      await setMany([['plans', data.breakdowns], ['library', data.library]], db())
      if (pending && localStorage.getItem(pendingKey) === pending) localStorage.removeItem(pendingKey)
    },
    checkpoint(data) {
      try {
        localStorage.setItem(pendingKey, JSON.stringify({ plans: data.breakdowns, library: data.library }))
      } catch {
        // IndexedDB may still succeed when the synchronous fallback is full.
      }
    },
    async reset() {
      await clear(db())
      localStorage.removeItem(pendingKey)
      localStorage.removeItem(settingsKey)
    },
  }
}
