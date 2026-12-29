import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js'
import { newId } from '../ids'
import { choiceAt, waitFromOldList } from './localChoices'
import { entryAt } from './localTrash'
import { breakdownKind, fingerprint, folderKind, libraryKind, nowhere, Records, same, type Kind } from './localRecords'
import { currentVersion, isObject, upgraded } from '../migration/examine'
import { localMarker } from '../migration/schemas'
import { oldLists } from '../migration/unversioned'
import { seedLibrary } from '../breakdown/seed'
import type { Breakdown, Move } from '../breakdown/types'

/*
 * The marker that tells what was already stored, and the two lists that older versions of the app read and write
 * (ADR 0003). This version takes edits from the lists and never changes them. Like `localRecords`, this works on the
 * contents of one transaction.
 */

const digest = (value: unknown) => bytesToHex(sha256(utf8ToBytes(fingerprint(value))))

/** What was already taken from one item in the lists older versions write. */
interface Imported {
  /** Digests of every version seen. */
  seen: string[]
  /** The record that follows it, and the revision last written from it. */
  target: string
  revision: string
}
type ImportedItems = Record<string, Imported>

/** Marks that the records exist, so "no records" can be told from "not migrated". */
interface Marker {
  /** Another one stops every version of the app that has this check (ADR 0004). */
  version: number
  /** False until the Move Library has had its first-run contents. */
  seeded: boolean
  imported: { breakdowns: ImportedItems; library: ImportedItems }
  /** By Pending Save key: the revisions last stored for that tab, newest tab last. */
  stored?: Record<string, string[]>
}
export const markerKey = 'records'
// Keep the names older versions use, so their data stays readable to them too.
const breakdownsKey = 'plans'
const libraryKey = 'library'

export interface OldLists { breakdowns: Breakdown[]; library: Move[] }

export const validList = <T extends { id: string }>(kind: Kind<T>, list: unknown): list is T[] => Array.isArray(list) && list.every(kind.valid)

/**
 * Bring in what a tab running an older version saved. Each version of an item is
 * taken once, so a list that still holds a deleted item doesn't bring it back.
 * An item missing from the list is not a deletion: that tab may never have seen it.
 * `wait` takes a version that competes with the stored one. Without it, both are kept as items of their own.
 */
function importList<T extends { id: string }>(
  records: Records<T>, list: T[], imported: ImportedItems, wait?: (id: string, value: T) => void,
): { imported: ImportedItems; copies: string[] } {
  const { kind } = records
  const next = { ...imported }
  const copies: string[] = []
  const prepared = kind.prepare(list, records.all().map(record => record.value))
  // Older versions fill in a missing URL when they load, without the user editing anything.
  const items = list.map((value, i) => ({ value: prepared[i], hash: digest({ ...value, slug: null }) }))
  if (kind.newestFirst) items.reverse()
  for (const { value: original, hash } of items) {
    const { id } = original
    // Own properties only: IDs come from stored data.
    const known = Object.hasOwn(next, id) ? next[id] : { seen: [], target: id, revision: '' }
    if (known.seen.includes(hash)) continue
    let { target, revision } = known
    const stored = records.get(target)
    const value = target === id ? original : kind.copy(original, target)
    // Older versions know no folders, so their lists say nothing about them.
    const { folder } = (stored?.value ?? {}) as Partial<Breakdown>
    const placed = (item: T) => folder ? { ...item, folder } : item
    const fit = (item: T) => kind.fit(item, records.others(item.id), false)!
    if (!stored) revision = records.add(fit(value))
    else if (same({ ...stored.value, ...nowhere }, { ...value, ...nowhere })) revision = stored.revision
    else if (stored.revision === revision && kind.updatedAt(value) >= kind.updatedAt(stored.value)) {
      revision = newId()
      const slug = (value as Partial<Breakdown>).slug ?? (stored.value as Partial<Breakdown>).slug
      records.put(fit(placed(slug ? { ...value, slug } : value)), stored.position, revision)
    } else if (wait) {
      // Edited here too, or older than what is stored. The user chooses.
      wait(target, placed(value))
    } else {
      target = newId()
      const copy = kind.fit(placed(kind.copy(original, target)), records.others(target), true)
      if (copy) {
        revision = newId()
        records.put(copy, stored.position, revision)
        copies.push(target)
      } else target = known.target
    }
    next[id] = { seen: [...known.seen, hash], target, revision }
  }
  return { imported: next, copies }
}

function readMarker(values: Map<string, unknown>) {
  const stored = values.get(markerKey)
  if (stored === undefined) return undefined
  const marker = upgraded(localMarker, stored, (value): value is Marker => isObject(value) && isObject(value.imported)
    && isObject(value.imported.breakdowns) && isObject(value.imported.library))
  if (!marker) throw Error('Invalid local data')
  return marker
}

export const isMigrated = (values: Map<string, unknown>) => !!readMarker(values)

/**
 * Create the records from the old lists, or take later edits from a tab that
 * still writes them. The old lists themselves are never changed here. `pending`
 * is a Pending Save in the old format. `seed` allows the first-run Move Library.
 * Returns the IDs of moves that were kept beside another one.
 */
export function importOldLists(values: Map<string, unknown>, { pending, seed }: { pending?: OldLists; seed: boolean }): string[] {
  const existing = readMarker(values)
  const breakdowns = new Records(breakdownKind, values)
  const library = new Records(libraryKind, values)
  breakdowns.all()
  library.all()
  new Records(folderKind, values).all()
  const { breakdowns: oldBreakdowns, library: entries } = oldLists(values.get(breakdownsKey) ?? [], values.get(libraryKey))
  if (!validList(breakdownKind, oldBreakdowns) || !(entries === undefined || validList(libraryKind, entries))) throw Error('Invalid local data')
  const marker: Marker = existing ?? { version: currentVersion(localMarker), seeded: !seed, imported: { breakdowns: {}, library: {} } }
  const next = { ...marker, imported: { ...marker.imported } }
  const copies: string[] = []
  for (const list of [{ breakdowns: oldBreakdowns, library: entries ?? [] }, ...pending ? [pending] : []]) {
    const first = importList(breakdowns, list.breakdowns, next.imported.breakdowns, (id, value) => waitFromOldList(values, id, value))
    const second = importList(library, list.library, next.imported.library)
    next.imported = { breakdowns: first.imported, library: second.imported }
    copies.push(...first.copies, ...second.copies)
  }
  if (seed && !next.seeded) {
    // An old list is an answer, even an empty one. After a reset there is none.
    if (existing || (!pending && entries === undefined)) {
      for (const entry of seedLibrary()) if (libraryKind.fit(entry, library.others(entry.id), true)) library.add(entry)
    }
    next.seeded = true
  }
  if (!existing || !same(marker, next)) values.set(markerKey, next)
  return copies
}

/** Delete everything that this version understands, but remember what was seen, so a tab running an older version cannot bring it back. */
export function clearRecords(values: Map<string, unknown>) {
  importOldLists(values, { seed: false })
  const marker = readMarker(values)!
  // The records were just checked. What waits or is in the trash can be damaged or from a later version, and stays then.
  const known = [breakdownKind, libraryKind, folderKind].map(kind => kind.prefix)
  for (const [key, value] of [...values]) {
    if (key === breakdownsKey || key === libraryKey || known.some(prefix => key.startsWith(prefix)) || choiceAt(key, value) || entryAt(key, value)) values.delete(key)
  }
  values.set(markerKey, { ...marker, seeded: false })
}

/** Revisions from this tab that were stored, by itself or from its Pending Save. Their records may be gone since. */
export const storedFrom = (values: Map<string, unknown>, key: string) => new Set(readMarker(values)?.stored?.[key])

/**
 * Note what this transaction stores for a tab. A tab whose Pending Save is still
 * `present` is never forgotten. Of the others, which may be open and unaware of it,
 * the last 500 are kept.
 */
export function noteStored(values: Map<string, unknown>, key: string, revisions: string[], present: () => string[]) {
  const marker = readMarker(values)!
  if (!revisions.length || same(marker.stored?.[key], revisions)) return
  const { [key]: _, ...others } = marker.stored ?? {}
  let keys = [...Object.keys(others), key]
  if (keys.length > 500) {
    const keep = new Set([...present(), ...keys.slice(-500)])
    keys = keys.filter(item => keep.has(item))
  }
  values.set(markerKey, { ...marker, stored: Object.fromEntries(keys.map(item => [item, item === key ? revisions : others[item]])) })
}

/** A tab stored its own Move Library, so it needs no first-run contents. */
export function markSeeded(values: Map<string, unknown>) {
  const marker = readMarker(values)!
  if (!marker.seeded) values.set(markerKey, { ...marker, seeded: true })
}
