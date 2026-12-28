import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js'
import { samePath, validPath, type LocalFolder } from './folders'
import { newId } from './ids'
import { seedLibrary } from './seed'
import { isNamed, sameSlug, slugify, uniqueSlug } from './slug'
import type { Breakdown, Move } from './types'
import { breakdownTitle } from './wording'

/*
 * The format of Local Breakdowns, their folders and the moves of the Move Library in IndexedDB, and
 * the rules for combining edits from several tabs (ADR 0003). Everything here is
 * synchronous and works on the contents of one transaction.
 */

/** One stored item. Fields this version doesn't know are kept. */
export interface StoredRecord<T> {
  revision: string
  /** Revisions this one replaced, newest last. */
  history: string[]
  /** Sort key within its collection. */
  position: number
  value: T
}

/** One item a tab wants to store. */
export interface Change<T> {
  id: string
  /** Undefined deletes the item. */
  value?: T
  position: number
  /** The revision the result gets, the same each time these edits are sent, so a repeated write is recognized. */
  revision: string
  /** Stored revisions these edits already include: the one the tab loaded, and any it may have written since. */
  lineage: string[]
  /** The item as this tab loaded it. */
  base?: T
  /** Where these edits go if another tab changed the item too. Fixed, so a repeated write makes one copy. */
  copyId: string
}

type Item = { id: string }
export interface Kind<T extends Item> {
  prefix: string
  /** Newest items come first. */
  newestFirst: boolean
  valid(value: unknown): value is T
  /** Fill in what older versions left out. */
  normalize(value: T): T
  /** Name items from an old list that have no URL yet. */
  prepare(values: T[], stored: T[]): T[]
  /** The result when both sides changed parts that don't compete. */
  combine(base: T | undefined, ours: T, theirs: T): T | undefined
  copy(value: T, id: string): T
  /** Adjust a value that must be unique among the others. Undefined: another item already says the same. */
  fit(value: T, others: T[], isNew: boolean): T | undefined
  /** Move an item that is still being edited to the identity of its stored copy. */
  rekey(live: T, sent: T, copy: T): void
  /** Take what storage adjusted in `sent`, unless it was edited again since. */
  follow(live: T, sent: T, stored: T): void
  updatedAt(value: T): number
}

/** Content as text, whatever order the fields are in. */
export function fingerprint(value: unknown): string {
  return JSON.stringify(value, (_, item) => item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1))) : item)
}
export const same = (a: unknown, b: unknown) => fingerprint(a) === fingerprint(b)
const digest = (value: unknown) => bytesToHex(sha256(utf8ToBytes(fingerprint(value))))

const suffix = ' (conflicting copy)'
/** The title of a version that was kept beside another one. */
export const conflictTitle = (title: string) => title.endsWith(suffix) ? title : breakdownTitle(title) + suffix

const text = (value: unknown) => typeof value === 'string'
/** Where an item is found: its URL and folder. They change independently of its content. */
const nowhere = { slug: null, folder: null }
const content = (value: Breakdown | undefined) => value && fingerprint({ ...value, ...nowhere })
function setFolder(value: Breakdown, folder: string[] | undefined) {
  if (folder?.length) value.folder = [...folder]
  else delete value.folder
  return value
}
const withSlug = (value: Breakdown) => value.slug || !isNamed(value.title) ? value : { ...value, slug: slugify(value.title) || 'breakdown' }
const slugs = (values: Breakdown[]) => values.flatMap(value => value.slug ? [value.slug] : [])

export const breakdownKind: Kind<Breakdown> = {
  prefix: 'breakdown:',
  newestFirst: true,
  // Old Breakdowns predate song, bpm and slug. Their IDs and annotations are required.
  valid(value): value is Breakdown {
    const breakdown = value as Breakdown
    return text(breakdown?.id) && text(breakdown.title) && text(breakdown.description)
      && (breakdown.folder === undefined || validPath(breakdown.folder))
      && (breakdown.slug == null || text(breakdown.slug)) && (breakdown.song == null || text(breakdown.song))
      && Array.isArray(breakdown.patterns) && breakdown.patterns.every(segment =>
        text(segment?.id) && text(segment.title) && text(segment.notes) && text(segment.leaders)
        && text(segment.followers) && (segment.timestamp === null || Number.isFinite(segment.timestamp)))
  },
  normalize: value => ({ ...value, song: value.song ?? '', bpm: value.bpm ?? null, slug: value.slug ?? null }),
  prepare(values, stored) {
    const taken = slugs([...stored, ...values])
    return values.map(value => {
      const named = withSlug(value)
      if (named === value) return value
      const slug = uniqueSlug(named.slug!, taken)
      taken.push(slug)
      return { ...value, slug }
    })
  },
  // The URL or the folder can change in one tab while the content changes in another.
  combine(base, ours, theirs) {
    if (!base) return undefined
    const slug = ours.slug === base.slug ? theirs.slug : ours.slug
    const folder = same(ours.folder, base.folder) ? theirs.folder : ours.folder
    if (content(theirs) === content(base)) return setFolder({ ...ours, slug }, folder)
    if (content(ours) === content(base)) return setFolder({ ...theirs, slug }, folder)
    return undefined
  },
  copy: (value, id) => withSlug({
    ...value, id, slug: null, title: conflictTitle(value.title),
    patterns: value.patterns.map(segment => ({ ...segment, id: newId() })),
  }),
  fit(value, others) {
    const taken = slugs(others)
    return value.slug && taken.some(slug => sameSlug(slug, value.slug!)) ? { ...value, slug: uniqueSlug(value.slug, taken) } : value
  },
  rekey(live, sent, copy) {
    const ids = new Map(sent.patterns.map((segment, i) => [segment.id, copy.patterns[i].id]))
    for (const segment of live.patterns) segment.id = ids.get(segment.id) ?? segment.id
    if (live.title === sent.title) live.title = copy.title
    if (live.slug === sent.slug) live.slug = copy.slug
    live.id = copy.id
  },
  // Only the URL and the folder can differ from what was sent.
  follow(live, sent, stored) {
    if (live.slug === sent.slug) live.slug = stored.slug
    if (same(live.folder, sent.folder)) setFolder(live, stored.folder)
  },
  updatedAt: value => value.updatedAt ?? 0,
}

export const libraryKind: Kind<Move> = {
  prefix: 'move:',
  newestFirst: false,
  valid(value): value is Move {
    return text((value as Move)?.id) && text((value as Move).name)
  },
  // Entries once carried default notes.
  normalize: ({ id, name }) => ({ id, name }),
  prepare: values => values,
  combine: () => undefined,
  // The name is the whole entry, so two versions already tell themselves apart.
  copy: (value, id) => ({ ...value, id }),
  fit(value, others, isNew) {
    const name = value.name.trim().toLowerCase()
    return isNew && others.some(other => other.name.trim().toLowerCase() === name) ? undefined : value
  },
  rekey(live, _sent, copy) { live.id = copy.id },
  follow() {},
  updatedAt: () => 0,
}

export const folderKind: Kind<LocalFolder> = {
  prefix: 'folder:',
  newestFirst: false,
  valid(value): value is LocalFolder {
    const folder = value as LocalFolder
    return text(folder?.id) && validPath(folder.path) && folder.path.length > 0
  },
  normalize: value => value,
  prepare: values => values,
  // Moved in two tabs. The Breakdowns in it follow the same rule, one at a time.
  combine: (_base, ours) => ours,
  copy: (value, id) => ({ ...value, id }),
  fit: (value, others, isNew) => isNew && others.some(other => samePath(other.path, value.path)) ? undefined : value,
  rekey(live, _sent, copy) { live.id = copy.id },
  follow() {},
  updatedAt: () => 0,
}

/** The records of one kind within a transaction. */
export class Records<T extends Item> {
  constructor(readonly kind: Kind<T>, private values: Map<string, unknown>) {}

  /** Stored records in order. Throws before anything is written if one is damaged. */
  all(): StoredRecord<T>[] {
    const records: StoredRecord<T>[] = []
    for (const [key, value] of this.values) {
      if (!key.startsWith(this.kind.prefix)) continue
      const record = value as StoredRecord<T>
      if (!this.kind.valid(record?.value) || key !== this.kind.prefix + record.value.id
        || !text(record.revision) || !Array.isArray(record.history) || !Number.isFinite(record.position)) throw Error('Invalid local data')
      records.push(record)
    }
    return records.sort((a, b) => a.position - b.position || (a.value.id < b.value.id ? -1 : 1))
  }

  get(id: string) {
    return this.values.get(this.kind.prefix + id) as StoredRecord<T> | undefined
  }

  others(id: string) {
    return this.all().map(record => record.value).filter(value => value.id !== id)
  }

  put(value: T, position: number, revision: string, lineage: string[] = []) {
    const before = this.get(value.id)
    const history = [...new Set([...before?.history ?? [], ...before ? [before.revision] : [], ...lineage])]
    this.values.set(this.kind.prefix + value.id, { ...before, revision, history: history.slice(-20), position, value })
  }

  delete(id: string) {
    this.values.delete(this.kind.prefix + id)
  }

  /**
   * Store one tab's change. Returns the ID that holds it: a copy's if another tab
   * changed the item too, or undefined if what is stored already stands. `before`
   * says that this change was stored earlier.
   */
  apply(change: Change<T>, before = false): string | undefined {
    const { id, value, position, revision, lineage } = change
    const stored = this.get(id)
    // Another page may have recovered these edits, and gone on from there or deleted the item.
    const holder = [...stored ? [stored] : [], ...this.all()].find(record => contains(record, revision))
    if (holder) return holder.revision === revision ? holder.value.id : undefined
    if (before) return undefined
    const theirs = stored && !lineage.includes(stored.revision)
    if (!value) {
      // An edit elsewhere outlives a deletion here.
      if (!theirs) this.delete(id)
      return undefined
    }
    if (stored && same(stored.value, value)) return id
    if (!theirs) {
      const fitted = this.kind.fit(value, this.others(id), !stored && !change.base)
      if (!fitted) return undefined
      this.put(fitted, stored?.position ?? position, revision, lineage)
      return id
    }
    const undone = same(change.base, value)
    // An edit that was undone before it reached storage. The other tab never saw it.
    if (undone && !lineage.slice(1).some(sent => contains(stored, sent))) return undefined
    const combined = undone ? undefined : this.kind.combine(change.base, value, stored.value)
    if (combined) {
      if (same(stored.value, combined)) return undefined
      const fitted = this.kind.fit(combined, this.others(id), false) ?? combined
      const ours = same({ ...combined, ...nowhere }, { ...value, ...nowhere })
      // This tab hasn't seen content it didn't write. A revision of its own would say it had.
      if (ours) this.put(fitted, stored.position, revision, lineage)
      else this.put(fitted, stored.position, newId(), [...lineage, revision])
      return ours ? id : undefined
    }
    return this.conflict(change, stored.position)
  }

  private conflict({ value, revision, lineage, copyId }: Change<T>, position: number) {
    const earlier = this.get(copyId)
    // Another page may have recovered this tab's Pending Save, and the copy may have been edited there.
    const id = earlier && !lineage.includes(earlier.revision) ? newId() : copyId
    const copy = this.kind.fit(this.kind.copy(value!, id), this.others(id), true)
    if (!copy) return undefined
    this.put(copy, earlier?.position ?? position, revision, lineage)
    return id
  }

  add(value: T, revision = newId()) {
    const positions = this.all().map(record => record.position)
    const position = !positions.length ? 0 : this.kind.newestFirst ? Math.min(...positions) - 1 : Math.max(...positions) + 1
    this.put(value, position, revision)
    return revision
  }
}

const contains = (record: StoredRecord<unknown>, revision: string) =>
  record.revision === revision || record.history.includes(revision)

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
  version: 1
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

export const validList = <T extends Item>(kind: Kind<T>, list: unknown): list is T[] => Array.isArray(list) && list.every(kind.valid)

/**
 * Bring in what a tab running an older version saved. Each version of an item is
 * taken once, so a list that still holds a deleted item doesn't bring it back.
 * An item missing from the list is not a deletion: that tab may never have seen it.
 */
function importList<T extends Item>(records: Records<T>, list: T[], imported: ImportedItems): { imported: ImportedItems; copies: string[] } {
  const { kind } = records
  const next = { ...imported }
  const copies: string[] = []
  const normalized = list.map(kind.normalize)
  const prepared = kind.prepare(normalized, records.all().map(record => record.value))
  // Older versions fill in a missing URL when they load, without the user editing anything.
  const items = normalized.map((value, i) => ({ value: prepared[i], hash: digest({ ...value, slug: null }) }))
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
    } else {
      // Edited here too, or older than what is stored. Keep both.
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
  const marker = values.get(markerKey) as Marker | undefined
  if (marker && (marker.version !== 1 || !marker.imported?.breakdowns || !marker.imported.library)) throw Error('Invalid local data')
  return marker
}

export const isMigrated = (values: Map<string, unknown>) => !!readMarker(values)

/**
 * Create the records from the old lists, or take later edits from a tab that
 * still writes them. The old lists themselves are never changed here. `pending`
 * is a Pending Save in the old format. `seed` allows the first-run Move Library. Returns the IDs of conflicting copies.
 */
export function importOldLists(values: Map<string, unknown>, { pending, seed }: { pending?: OldLists; seed: boolean }): string[] {
  const existing = readMarker(values)
  const breakdowns = new Records(breakdownKind, values)
  const library = new Records(libraryKind, values)
  breakdowns.all()
  library.all()
  const oldBreakdowns = values.get(breakdownsKey) ?? []
  const entries = values.get(libraryKey)
  if (!validList(breakdownKind, oldBreakdowns) || !(entries === undefined || validList(libraryKind, entries))) throw Error('Invalid local data')
  const marker: Marker = existing ?? { version: 1, seeded: !seed, imported: { breakdowns: {}, library: {} } }
  const next = { ...marker, imported: { ...marker.imported } }
  const copies: string[] = []
  for (const list of [{ breakdowns: oldBreakdowns, library: entries ?? [] }, ...pending ? [pending] : []]) {
    const first = importList(breakdowns, list.breakdowns, next.imported.breakdowns)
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

/** Give every folder of a stored Breakdown a record, so it stays when the Breakdown leaves. */
export function keepFolders(values: Map<string, unknown>) {
  const folders = new Records(folderKind, values)
  const known = folders.all().map(record => record.value.path)
  for (const { value } of new Records(breakdownKind, values).all()) {
    value.folder?.forEach((_, i, path) => {
      const part = path.slice(0, i + 1)
      if (known.some(item => samePath(item, part))) return
      known.push(part)
      folders.add({ id: newId(), path: part })
    })
  }
}

/** Give Breakdowns that never left the editor a URL. One that may still be open for naming is left alone. */
export function nameBreakdowns(values: Map<string, unknown>) {
  const records = new Records(breakdownKind, values)
  for (const { value, position } of records.all()) {
    if (value.slug || !isNamed(value.title) || Date.now() - value.updatedAt < 60_000) continue
    records.put(breakdownKind.fit(withSlug(value), records.others(value.id), false)!, position, newId())
  }
}

/** Delete everything, but remember what was seen, so a tab running an older version cannot bring it back. */
export function clearRecords(values: Map<string, unknown>) {
  importOldLists(values, { seed: false })
  const marker = readMarker(values)!
  values.clear()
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
