import { samePath, validPath, type LocalFolder } from '../breakdown/folders'
import { newId } from '../ids'
import { isNamed, sameSlug, slugify, uniqueSlug } from '../breakdown/slug'
import type { Breakdown, Move } from '../breakdown/types'
import { currentVersion, upgraded, type Schema } from '../migration/examine'
import { breakdownRecord, folderRecord, moveRecord } from '../migration/schemas'
import { breakdownTitle } from '../wording'

/*
 * The format of Local Breakdowns, their folders and the moves of the Move Library in IndexedDB, and
 * the rules for combining edits from several tabs (ADR 0003). Everything here is
 * synchronous and works on the contents of one transaction.
 */

export interface LocalData {
  breakdowns: Breakdown[]
  library: Move[]
  folders: LocalFolder[]
}

/** One stored item. Fields this version doesn't know are kept. */
export interface StoredRecord<T> {
  /** Which format it is (ADR 0004). `revision` says which edit. */
  version: number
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
  /** The ID under which these edits are kept if another tab changed the item too. Fixed, so that a repeated write keeps them once. */
  copyId: string
}

type Item = { id: string }
export interface Kind<T extends Item> {
  prefix: string
  schema: Schema
  /** Newest items come first. */
  newestFirst: boolean
  valid(value: unknown): value is T
  /** Name items from an old list that have no URL yet. */
  prepare(values: T[], stored: T[]): T[]
  /** The result when both sides changed parts that don't compete. */
  combine(base: T | undefined, ours: T, theirs: T): T | undefined
  /** The same content as an item of its own, for a move or a backup. A Breakdown in the app never doubles by itself. */
  copy(value: T, id: string): T
  /** Adjust a value that must be unique among the others. Undefined: another item already says the same. */
  fit(value: T, others: T[], isNew: boolean): T | undefined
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

const suffix = ' (other version)'
/** The title of a version in a backup that also has the other one. Earlier versions of the app kept both, as a “conflicting copy”. */
const otherTitle = (title: string) => title.endsWith(suffix) || title.endsWith(' (conflicting copy)') ? title : breakdownTitle(title) + suffix

const text = (value: unknown) => typeof value === 'string'
/** Where an item is found: its URL and folder. They change independently of its content. */
export const nowhere = { slug: null, folder: null }
/** What the user wrote, whatever its URL and folder are. */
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
  schema: breakdownRecord,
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
    ...value, id, slug: null, title: otherTitle(value.title),
    patterns: value.patterns.map(segment => ({ ...segment, id: newId() })),
  }),
  fit(value, others) {
    const taken = slugs(others)
    return value.slug && taken.some(slug => sameSlug(slug, value.slug!)) ? { ...value, slug: uniqueSlug(value.slug, taken) } : value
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
  schema: moveRecord,
  newestFirst: false,
  valid(value): value is Move {
    return text((value as Move)?.id) && text((value as Move).name)
  },
  prepare: values => values,
  combine: () => undefined,
  // The name is the whole entry, so two versions already tell themselves apart.
  copy: (value, id) => ({ ...value, id }),
  fit(value, others, isNew) {
    const name = value.name.trim().toLowerCase()
    return isNew && others.some(other => other.name.trim().toLowerCase() === name) ? undefined : value
  },
  follow() {},
  updatedAt: () => 0,
}

export const folderKind: Kind<LocalFolder> = {
  prefix: 'folder:',
  schema: folderRecord,
  newestFirst: false,
  valid(value): value is LocalFolder {
    const folder = value as LocalFolder
    return text(folder?.id) && validPath(folder.path) && folder.path.length > 0
  },
  prepare: values => values,
  // Moved in two tabs. The Breakdowns in it follow the same rule, one at a time.
  combine: (_base, ours) => ours,
  copy: (value, id) => ({ ...value, id }),
  fit: (value, others, isNew) => isNew && others.some(other => samePath(other.path, value.path)) ? undefined : value,
  follow() {},
  updatedAt: () => 0,
}

/** A record as this version writes it. */
export const newRecord = <T extends Item>(kind: Kind<T>, record: Omit<StoredRecord<T>, 'version'>): StoredRecord<T> =>
  ({ ...record, version: currentVersion(kind.schema) })

/** A stored record in the current format, the very object if it already is. Undefined if it isn't understood. */
export const currentRecord = <T extends Item>(kind: Kind<T>, input: unknown) => upgraded(kind.schema, input, (value): value is StoredRecord<T> => {
  const record = value as StoredRecord<T> | undefined
  return kind.valid(record?.value) && text(record.revision) && Array.isArray(record.history) && Number.isFinite(record.position)
})

/** The same for what is stored under `key`, which has to be the one for its ID. Whoever writes or deletes goes by the ID. */
export function recordAt<T extends Item>(kind: Kind<T>, key: string, stored: unknown) {
  const record = currentRecord(kind, stored)
  return record && key === kind.prefix + record.value.id ? record : undefined
}

/** What `apply` answers when both sides changed the item. Nothing was stored, and the caller decides what becomes of the change. */
export const competes = Symbol('competes')

/** The records of one kind within a transaction. */
export class Records<T extends Item> {
  constructor(readonly kind: Kind<T>, private values: Map<string, unknown>) {}

  /** Stored records in order. Throws before anything is written if one is damaged. */
  all(): StoredRecord<T>[] {
    const records: StoredRecord<T>[] = []
    for (const [key, value] of this.values) {
      if (!key.startsWith(this.kind.prefix)) continue
      records.push(this.read(key, value))
    }
    return records.sort((a, b) => a.position - b.position || (a.value.id < b.value.id ? -1 : 1))
  }

  private read(key: string, value: unknown) {
    const record = recordAt(this.kind, key, value)
    if (!record) throw Error('Invalid local data')
    return record
  }

  /** Throws if it is damaged, so nothing replaces or deletes that. */
  get(id: string) {
    const key = this.kind.prefix + id
    return this.values.has(key) ? this.read(key, this.values.get(key)) : undefined
  }

  others(id: string) {
    return this.all().map(record => record.value).filter(value => value.id !== id)
  }

  put(value: T, position: number, revision: string, lineage: string[] = []) {
    const before = this.get(value.id)
    const history = [...new Set([...before?.history ?? [], ...before ? [before.revision] : [], ...lineage])]
    this.values.set(this.kind.prefix + value.id, newRecord(this.kind, { ...before, revision, history: history.slice(-20), position, value }))
  }

  delete(id: string) {
    this.get(id)
    this.values.delete(this.kind.prefix + id)
  }

  /**
   * Store one tab's change. Returns the ID that holds it, undefined if what is stored already stands,
   * or `competes`. `before` says that this change was stored earlier.
   */
  apply(change: Change<T>, before = false): string | typeof competes | undefined {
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
    return competes
  }

  /** Keep a change that competes as an item of its own. */
  keepBoth({ id: original, value, revision, lineage, copyId }: Change<T>) {
    const earlier = this.get(copyId)
    // Another page may have recovered this tab's Pending Save, and the copy may have been edited there.
    const id = earlier && !lineage.includes(earlier.revision) ? newId() : copyId
    const copy = this.kind.fit(this.kind.copy(value!, id), this.others(id), true)
    if (!copy) return undefined
    this.put(copy, earlier?.position ?? this.get(original)!.position, revision, lineage)
    return id
  }

  add(value: T, revision = newId()) {
    const positions = this.all().map(record => record.position)
    const position = !positions.length ? 0 : this.kind.newestFirst ? Math.min(...positions) - 1 : Math.max(...positions) + 1
    this.put(value, position, revision)
    return revision
  }
}

export const contains = (record: StoredRecord<unknown>, revision: string) =>
  record.revision === revision || record.history.includes(revision)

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
