import { timings } from '../timings'
import { type DriveFile, folderType } from './drive'

/** Drive's listings were late by one to two seconds after a change. A listing requested within this time doesn't undo one. */
const listingLag = 10_000

/**
 * What was added, moved, trashed or restored here, to correct a listing that Drive answered too late to know it.
 * A listing is requested `since` a change, the number that `asking` gave.
 */
export function listingChanges() {
  const trash = Symbol('trash')
  /** When each item last left each folder, or under `trash` all of them. Coming back to a folder clears it. */
  const left = new Map<string, Map<string | typeof trash, number>>()
  /** Documents and folders added here, with when. A listing requested before that misses them. */
  const arrivals = new Map<string, { file: DriveFile; folder: string; at: number }>()
  /** Folders restored here, with when. What is in them stays marked as trashed for a moment. */
  const returned = new Map<string, number>()
  /** What went to the trash with each folder, to know it again when the folder is restored. */
  const trashedWith = new Map<string, readonly DriveFile[]>()

  /** Counts what left and arrived, to tell what happened after a listing was requested. */
  let changes = 0
  /** The changes that Drive's listings can still miss, with when they were made. */
  const fresh: { change: number; time: number }[] = []
  let old = 0
  function changed() {
    fresh.push({ change: ++changes, time: Date.now() })
    return changes
  }
  const leave = (id: string, from: string | typeof trash) => { left.set(id, (left.get(id) ?? new Map()).set(from, changed())) }
  const leftSince = (id: string, from: string | typeof trash, since: number) => (left.get(id)?.get(from) ?? 0) > since
  const parentOf = (file: DriveFile) => file.parents?.[0] ?? ''
  function added(file: DriveFile, folder = parentOf(file)) {
    arrivals.set(file.id, { file, folder, at: changed() })
  }

  return {
    /** The last change that a listing requested now has for certain. */
    asking() {
      while (fresh.length && Date.now() - fresh[0].time >= listingLag) old = fresh.shift()!.change
      return old
    },
    /** A listing requested at `since`, with what was added and without what left here meanwhile. */
    upToDate(folder: string, files: DriveFile[], since: number) {
      const listed = files.filter(({ id }) => !leftSince(id, trash, since) && !leftSince(id, folder, since))
      const missed = [...arrivals.values()].filter(({ file: { id }, folder: to, at }) => to === folder && at > since
        && !files.some(file => file.id === id) && !leftSince(id, trash, at) && !leftSince(id, folder, at))
      return missed.length ? [...missed.map(({ file }) => file).reverse(), ...listed] : listed
    },
    /** Set while Drive can't be asked yet for a folder that was just restored, or for one inside it. */
    returning(path: readonly DriveFile[]) {
      const wait = Math.max(0, ...path.map(({ id }) => (returned.get(id) ?? 0) + timings.returnToListing - Date.now()))
      return wait ? new Promise<void>(resolve => setTimeout(resolve, wait)) : undefined
    },
    added,
    moved(id: string, from: string, to: string) {
      leave(id, from)
      left.get(id)!.delete(to)
    },
    trashed(id: string, inside: readonly DriveFile[]) {
      trashedWith.set(id, inside)
      leave(id, trash)
      for (const item of inside) leave(item.id, trash)
    },
    trashedSince: (id: string, since: number) => leftSince(id, trash, since),
    /** Returns what came back with a folder. */
    restored(file: DriveFile) {
      // A listing asked for before the deletion has it, rightly by now. One asked for in between gets it from `added`.
      left.get(file.id)?.delete(trash)
      if (file.mimeType === folderType) returned.set(file.id, Date.now())
      const inside = trashedWith.get(file.id) ?? []
      for (const item of inside) {
        left.get(item.id)?.delete(trash)
        added(item)
      }
      trashedWith.delete(file.id)
      return inside
    },
  }
}
