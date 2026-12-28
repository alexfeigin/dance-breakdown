import { shallowRef } from 'vue'
import type { DriveReference } from '../lib/breakdown/types'
import type { ConnectedWorkspace, DriveFile } from '../lib/drive/drive'
import { cannotOpen } from '../lib/drive/driveErrors'
import { viewedDocuments, withKey } from '../lib/drive/driveLibrary'
import type { listingChanges } from '../lib/drive/driveListings'
import { type CachedRecent, type driveViewWriter, newestFirst, readRecent } from '../lib/drive/driveViewCache'
import { untilAny } from '../lib/signals'

const recentLimit = 6

/** Breakdowns this account viewed last, newest first: from Drive's record, with those opened here that its list doesn't have yet. */
export function driveRecent(
  connected: ConnectedWorkspace, cached: CachedRecent[], store: ReturnType<typeof driveViewWriter>,
  known: ReadonlyMap<string, DriveReference>, changes: ReturnType<typeof listingChanges>,
) {
  const recent = shallowRef<readonly DriveFile[]>(newestFirst(cached).slice(0, recentLimit))
  function set(files: Iterable<DriveFile>) {
    recent.value = newestFirst(files).slice(0, recentLimit)
    // What makes room is decided by everything stored, which can be newer than what this tab knows.
    void store.recent(recent.value, recentLimit)
  }
  /** Lost access. What another tab stored after `since`, when the check that found this began, stays. */
  function drop(id: string, since = Infinity) {
    recent.value = recent.value.filter(item => item.id !== id)
    void store.dropRecent(id, since)
  }
  function viewed(file: DriveFile) {
    const time = new Date().toISOString()
    set([{ ...file, viewedByMeTime: time }, ...recent.value.filter(item => item.id !== file.id)])
    connected.drive.view(file, time, connected.signal).catch(() => {})
  }
  async function refresh(attempt: AbortSignal) {
    const signal = untilAny(connected.signal, attempt)
    const since = Date.now()
    const before = recent.value
    const asked = changes.asking()
    // Another tab can hold the only record of a view that Drive refused.
    const remembered = new Map(newestFirst([...await readRecent(connected.account.permissionId), ...before]).reverse()
      .map(file => [file.id, file]))
    signal.throwIfAborted()
    const gone: string[] = []
    const result = new Map<string, DriveFile>()
    let failure: unknown
    // Drive's list lags behind an open and behind lost access. The file itself answers at once.
    async function check(file: DriveFile) {
      const shown = remembered.get(file.id)
      try {
        const current = await connected.drive.metadata(withKey(file, shown, known.get(file.id)), signal)
        if (!current.capabilities?.canDownload) {
          gone.push(file.id)
          return
        }
        // The time this browser sent may not have arrived, or never will.
        const latest = newestFirst([current, file, ...(shown ? [shown] : [])])[0]
        result.set(file.id, { ...current, viewedByMeTime: latest.viewedByMeTime })
      } catch (error) {
        signal.throwIfAborted()
        if (cannotOpen(error)) {
          gone.push(file.id)
          return
        }
        failure ??= error
        result.set(file.id, shown ?? file)
      }
    }
    // Go on to older items until enough of them can be opened.
    const listed = viewedDocuments(connected.drive, signal)
    const checked = new Set<string>()
    let found = 0
    while (found < recentLimit) {
      const batch: DriveFile[] = []
      while (batch.length < recentLimit) {
        const next = await listed.next()
        if (next.done) break
        if (!checked.has(next.value.id)) batch.push(next.value)
        checked.add(next.value.id)
      }
      if (!batch.length) break
      await Promise.all(batch.map(check))
      found = result.size
    }
    await Promise.all([...remembered.values()].filter(file => !checked.has(file.id)).map(check))
    signal.throwIfAborted()
    // What was opened, or found to be gone, during the check is newer than the check.
    for (const file of recent.value) if (!before.includes(file)) result.set(file.id, file)
    for (const file of before) if (!recent.value.some(item => item.id === file.id)) result.delete(file.id)
    // Trashed here after its own check, while others were still being checked. A move keeps it.
    for (const { id } of result.values()) if (changes.trashedSince(id, asked)) result.delete(id)
    for (const id of gone) if (!result.has(id)) drop(id, since)
    set(result.values())
    if (failure) throw failure
  }
  return { recent, set, drop, viewed, refresh }
}
