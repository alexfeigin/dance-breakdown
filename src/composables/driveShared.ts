import { shallowRef } from 'vue'
import type { DriveReference } from '../lib/breakdown/types'
import type { ConnectedWorkspace, DriveFile } from '../lib/drive/drive'
import { MissingFile, TrashedFile } from '../lib/drive/driveErrors'
import { sharedDocuments, withKey } from '../lib/drive/driveLibrary'
import type { CachedShared, driveViewWriter } from '../lib/drive/driveViewCache'
import { untilAny } from '../lib/signals'
import type { createDocumentCache } from './documentCache'

/** Breakdowns shared with this account, as last listed by Drive or opened here. `lost`: this one can't be opened any more. */
export function driveShared(
  connected: ConnectedWorkspace, cached: CachedShared[], store: ReturnType<typeof driveViewWriter>,
  known: Map<string, DriveReference>, documents: ReturnType<typeof createDocumentCache>, lost: (id: string, since: number) => void,
) {
  const shared = shallowRef<readonly DriveFile[]>(cached.filter((file): file is DriveFile => !!file.name && file.ownedByMe === false))
  const find = (id: string) => shared.value.find(file => file.id === id)
  // Remembered without a tile, because they can still use a Video: files opened before #17, of which only
  // the ID and key are known until Drive answers, and files whose ownership moved to this account.
  const untiled = new Map<string, DriveReference>(cached.filter(file => !find(file.id)).map(file => [file.id, file]))
  for (const file of cached) known.set(file.id, file)
  function keep(file: DriveFile) {
    known.set(file.id, file)
    const mine = file.ownedByMe !== false
    if (mine && !find(file.id) && !untiled.has(file.id)) return
    const others = shared.value.filter(item => item.id !== file.id)
    if (mine) untiled.set(file.id, file)
    else untiled.delete(file.id)
    shared.value = mine ? others : [...others, file]
    void store.shared(file)
  }
  /** What another tab stored after `since`, when the check that found this began, stays. */
  function drop(id: string, since = Infinity) {
    if (!untiled.delete(id) && !find(id)) return
    shared.value = shared.value.filter(item => item.id !== id)
    void store.dropShared(id, since)
  }
  async function refresh(attempt: AbortSignal) {
    const signal = untilAny(connected.signal, attempt)
    const listed = await sharedDocuments(connected.drive, signal)
    signal.throwIfAborted()
    // Drive's list lags behind approvals and removals by a minute or more. The
    // file itself answers at once, so it decides about every listed or shown document.
    const files = new Map([...shared.value, ...listed].map(file => [file.id, file]))
    const queue = new Map<string, DriveReference>([...untiled, ...files]).values()
    async function worker() {
      for (const file of queue) {
        if (signal.aborted) return
        const shown = find(file.id)
        const ref = withKey(file, shown, untiled.get(file.id))
        const since = Date.now()
        let current = files.get(file.id) && withKey(files.get(file.id)!, ref)
        try {
          current = (await documents.read(ref, true)).file
        } catch (error) {
          if (signal.aborted) return
          // Only a confirmed 404 or trash is lost access. Opening it again meanwhile replaces `shown`.
          if (error instanceof MissingFile || error instanceof TrashedFile) {
            if (find(file.id) === shown) lost(file.id, since)
            continue
          }
        }
        if (signal.aborted) return
        if (current) keep(current)
      }
    }
    await Promise.all(Array.from({ length: 3 }, worker))
  }
  return { shared, find, keep, drop, refresh }
}
