import { clear, createStore, getMany, setMany } from 'idb-keyval'
import type { Breakdown, LibraryEntry } from './types'

export interface Workspace {
  breakdowns: Breakdown[]
  library: LibraryEntry[]
}

export interface WorkspaceStorage {
  read(): Promise<{ data: Partial<Workspace>; recovered: boolean }>
  write(data: Workspace): Promise<void>
  checkpoint(data: Workspace): void
  reset(): Promise<void>
}

const prefix = 'wcs-sequence-planner:'
const pendingKey = prefix + 'pending'

export function localStorageAdapter(): WorkspaceStorage {
  let store: ReturnType<typeof createStore>
  const db = () => store ??= createStore('wcs-sequence-planner', 'kv')
  return {
    async read() {
      const [plans, library] = await getMany(['plans', 'library'], db())
      const pending = localStorage.getItem(pendingKey)
      if (pending !== null) {
        const snapshot = JSON.parse(pending)
        if (!Array.isArray(snapshot?.plans) || !Array.isArray(snapshot.library)) throw Error('Invalid pending save')
        return { data: { breakdowns: snapshot.plans, library: snapshot.library }, recovered: true }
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
      for (const key of Object.keys(localStorage)) {
        if (key.startsWith(prefix)) localStorage.removeItem(key)
      }
    },
  }
}
