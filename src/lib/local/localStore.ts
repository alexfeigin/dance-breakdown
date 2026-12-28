import { toRaw } from 'vue'
import { isInside, type LocalFolder } from '../breakdown/folders'
import { newId } from '../ids'
import { openKv } from '../kv'
import { asBreakdowns, choiceRecords, choices, choicesFor, settleChoices, wait, type Choice } from './localChoices'
import {
  breakdownKind, competes, fingerprint, folderKind, keepFolders, libraryKind, nameBreakdowns, Records, same,
  type Change, type Kind, type StoredRecord,
} from './localRecords'
import { clearRecords, importOldLists, isMigrated, markSeeded, noteStored, storedFrom, validList } from './localMarker'
import { clearExpired, lateEdit, takeOut, trashedItems, trashRecords, type TrashedItem } from './localTrash'
import { databaseName, openFolderKey, pendingKey, settingsKey } from '../storageKeys'
import type { Breakdown, Move } from '../breakdown/types'

export interface LocalData {
  breakdowns: Breakdown[]
  library: Move[]
  folders: LocalFolder[]
}

/** Reported synchronously while stored changes are applied to the data on screen. */
export interface LocalEvents {
  /** Wraps every update of the data on screen, so the caller can follow the Breakdown it shows. */
  applying(update: () => void): void
  /** Every version of a Breakdown that waits for the user's choice, newest first. */
  waiting(choices: Choice[]): void
  /** A move was changed in two tabs, and both names are kept in the Move Library. */
  moveConflict(move: Move): void
  /** Other tabs changed the Segments or Cuts of these Breakdowns. Reported once per update. */
  cutsReplaced(ids: ReadonlySet<string>): void
  /** This Breakdown was deleted, here or in another tab. */
  removed(id: string): void
  /** What is in the trash now, newest first. */
  trashed(items: TrashedItem[]): void
}

/** A deletion, restoration or choice, within the transaction that stores this tab's edits. `knows`: whether this tab has seen that revision. */
export type ExtraChange = (values: Map<string, unknown>, knows: (id: string, revision: string) => boolean) => void

/** What can still be saved to a file when loading failed: all data that could be read, or a damaged Pending Save as text. */
export class PendingSaveRecovery extends Error {
  constructor(readonly raw: string | undefined, readonly data?: LocalData, options?: ErrorOptions) {
    super(data ? 'Unable to read local data' : 'Invalid Pending Save', options)
  }
}

type Changes = { [K in keyof LocalData]: Change<LocalData[K][number]>[] }

interface PendingSave {
  key: string
  raw: string
  data: LocalData
  /** Missing in the format older versions write, which holds everything and says nothing about what changed. */
  changes?: Changes
  kept?: { [K in keyof LocalData]: Kept }
}

/** Revision and position of the items a tab had not changed, by ID. */
type Kept = Record<string, [revision: string, position: number]>

const validKept = (kept: unknown) => !!kept && typeof kept === 'object'
  && Object.values(kept).every(item => Array.isArray(item) && typeof item[0] === 'string' && Number.isFinite(item[1]))

function validChanges(changes: unknown): changes is Change<never>[] {
  return Array.isArray(changes) && changes.every(change => typeof change?.id === 'string' && typeof change.revision === 'string'
    && typeof change.copyId === 'string' && Number.isFinite(change.position)
    && Array.isArray(change.lineage) && change.lineage.every((item: unknown) => typeof item === 'string'))
}

function parsePendingSave(key: string, raw: string): PendingSave | undefined {
  try {
    // Pending Saves from before there were folders have none.
    const { plans: breakdowns, library, folders = [], changes, kept } = JSON.parse(raw)
    if (!validList(breakdownKind, breakdowns) || !validList(libraryKind, library) || !validList(folderKind, folders)) return undefined
    const data = { breakdowns, library, folders }
    if (key === pendingKey) return { key, raw, data }
    const folderChanges = changes?.folders ?? []
    if (!validChanges(changes?.breakdowns) || !validChanges(changes.library) || !validChanges(folderChanges)) return undefined
    if (kept && !(validKept(kept.breakdowns) && validKept(kept.library) && validKept(kept.folders ?? {}))) return undefined
    const values = <T extends { id: string }>(items: T[], list: Change<T>[]) =>
      list.map(change => ({ ...change, value: items.find(item => item.id === change.id) }))
    return {
      key, raw, data, kept: kept && { folders: {}, ...kept },
      changes: { breakdowns: values(breakdowns, changes.breakdowns), library: values(library, changes.library), folders: values(folders, folderChanges) },
    }
  } catch {
    // Preserve the original bytes for manual recovery, including truncated JSON.
    return undefined
  }
}

// Each tab writes its own Pending Save. Older versions share `pendingKey`.
const tabPrefix = pendingKey + ':'
function pendingKeys() {
  const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!)
  return keys.filter(key => key === pendingKey || key.startsWith(tabPrefix)).sort()
}

/** What this tab knows about one stored item. */
interface Track<T> {
  /** The item as last loaded or saved. Undefined until a new item is stored. */
  base?: T
  json?: string
  position: number
  lineage: string[]
  copyId: string
  /** The last version sent. Sending it again keeps its revision. */
  sent?: { json?: string; revision: string }
}

const revisions = ({ breakdowns, library, folders }: Changes) => [...breakdowns, ...library, ...folders].map(change => change.revision)

/**
 * The records as Pending Saves know them, from before their edits. Tabs can have
 * loaded different versions of an item. The newest is used, and an edit of another
 * one then competes with it like it would in storage. If it can't be told which of
 * two is newer, both are in the backup.
 */
function rebuildRecords(saves: PendingSave[]) {
  const values = new Map<string, unknown>()
  const rebuild = <T extends { id: string }>(kind: Kind<T>, tabs: { items: T[]; changes: Change<T>[]; kept?: Kept }[]) => {
    const put = (value: T, position: number, revision: string) => values.set(kind.prefix + value.id, { revision, history: [], position, value })
    const unedited = new Map<string, { item: T; position: number; revision: string }[]>()
    for (const { items, changes, kept = {} } of tabs) {
      const changed = new Set(changes.map(change => change.id))
      items.forEach((item, i) => {
        if (changed.has(item.id)) return
        const [revision, position] = Object.hasOwn(kept, item.id) ? kept[item.id] : [newId(), i]
        const versions = unedited.get(item.id) ?? []
        if (!versions.some(version => same(version.item, item))) unedited.set(item.id, [...versions, { item, position, revision }])
      })
    }
    for (const versions of unedited.values()) {
      const date = Math.max(...versions.map(version => kind.updatedAt(version.item)))
      versions.filter(version => kind.updatedAt(version.item) === date).forEach(({ item, position, revision }, i) => {
        if (i) put(kind.copy(item, newId()), position, newId())
        else put(item, position, revision)
      })
    }
    const records = new Records(kind, values)
    for (const { changes } of tabs) {
      for (const { id, base, position, lineage } of changes) {
        if (!kind.valid(base) || base.id !== id || !lineage.length) continue
        const known = records.get(id)
        if (!known || kind.updatedAt(base) > kind.updatedAt(known.value)) put(base, position, lineage[0])
      }
    }
  }
  const tabs = saves.filter(save => save.changes)
  rebuild(breakdownKind, tabs.map(({ data, changes, kept }) => ({ items: data.breakdowns, changes: changes!.breakdowns, kept: kept?.breakdowns })))
  rebuild(libraryKind, tabs.map(({ data, changes, kept }) => ({ items: data.library, changes: changes!.library, kept: kept?.library })))
  rebuild(folderKind, tabs.map(({ data, changes, kept }) => ({ items: data.folders, changes: changes!.folders, kept: kept?.folders })))
  return values
}

const plain = <T>(value: T): T => JSON.parse(JSON.stringify(toRaw(value)))
const cuts = (item: object) => JSON.stringify((item as Partial<Breakdown>).patterns?.map(segment => [segment.id, segment.timestamp]))

/** Make `live` equal to `value` in place. Segments keep their objects, so fields and players on screen stay. */
function overwrite(live: object, value: object) {
  const target = live as Record<string, unknown>
  for (const key of Object.keys(target)) if (!(key in value)) delete target[key]
  for (const [key, next] of Object.entries(plain(value))) {
    if (fingerprint(target[key]) === fingerprint(next)) continue
    if (key !== 'patterns') target[key] = next
    else {
      const segments = new Map((target.patterns as Breakdown['patterns']).map(segment => [segment.id, segment]))
      target.patterns = (next as Breakdown['patterns']).map(segment => {
        const existing = segments.get(segment.id)
        if (existing) overwrite(existing, segment)
        return existing ?? segment
      })
    }
  }
}

/** One collection as this tab sees it: what is on screen, and what each item was when last stored. */
class Collection<T extends { id: string }> {
  private tracks = new Map<string, Track<T>>()
  constructor(readonly kind: Kind<T>) {}

  forget() {
    this.tracks.clear()
  }

  /** Whether the item is exactly as stored. */
  stored(item: T) {
    return this.tracks.get(item.id)?.json === fingerprint(toRaw(item))
  }

  /** Stored, and no other version was sent since that may still land or be recovered. */
  private settled(item: T) {
    return this.stored(item) && this.tracks.get(item.id)!.lineage.length === 1
  }

  unchanged(live: T[]) {
    return live.length === this.tracks.size && live.every(item => this.settled(item))
  }

  private place(live: T[]) {
    const known = live.map(item => this.tracks.get(item.id)?.position)
    for (let start = 0; start < live.length; start++) {
      if (known[start] !== undefined) continue
      let end = start
      while (end < live.length && known[end] === undefined) end++
      const [before, after, count] = [known[start - 1], known[end], end - start]
      for (let i = 0; i < count; i++) {
        known[start + i] = before === undefined ? (after === undefined ? i : after - count + i)
          : after === undefined ? before + 1 + i : before + (after - before) * (i + 1) / (count + 1)
      }
    }
    return known as number[]
  }

  /** What differs from storage. Each change gets the revision it will be stored under. */
  changes(live: T[]): Change<T>[] {
    const result: Change<T>[] = []
    const positions = this.place(live)
    const present = new Set<string>()
    const add = (id: string, track: Track<T>, value?: T) => {
      const json = value && fingerprint(value)
      if (!track.sent || track.sent.json !== json) {
        track.sent = { json, revision: newId() }
        // Until the outcome is known, storage may hold this revision.
        track.lineage.push(track.sent.revision)
      }
      const { revision } = track.sent
      const lineage = track.lineage.filter(item => item !== revision)
      result.push({ id, value, position: track.position, revision, lineage, base: track.base, copyId: track.copyId })
    }
    live.forEach((item, i) => {
      present.add(item.id)
      if (this.settled(item)) return
      let track = this.tracks.get(item.id)
      if (!track) this.tracks.set(item.id, track = { position: positions[i], lineage: [], copyId: newId() })
      add(item.id, track, plain(item))
    })
    for (const [id, track] of this.tracks) if (!present.has(id)) add(id, track)
    return result
  }

  /** What a Pending Save says about the items it doesn't change. */
  kept(changes: Change<T>[]): Kept {
    const changed = new Set(changes.map(change => change.id))
    return Object.fromEntries([...this.tracks].filter(([id]) => !changed.has(id)).map(([id, { lineage, position }]) => [id, [lineage[0], position]]))
  }

  snapshot(live: T[]) {
    return new Map(live.map(item => [item.id, fingerprint(toRaw(item))]))
  }

  track({ value, revision, position }: StoredRecord<T>, lineage: string[] = [], sent?: Track<T>['sent']) {
    this.tracks.set(value.id, { base: value, json: fingerprint(value), position, lineage: [revision, ...lineage], copyId: newId(), sent })
  }

  knows(id: string) {
    return this.tracks.has(id)
  }

  /** Whether this tab loaded or wrote that version of the item. */
  has(id: string, revision: string) {
    return !!this.tracks.get(id)?.lineage.includes(revision)
  }

  untrack(id: string) {
    this.tracks.delete(id)
  }

  /**
   * Show what is stored after this tab sent `sent`. `holders` says which record has
   * each change: its own, that of a move kept beside another, or none when the stored one stands. The
   * user may have gone on editing since `snapshot`. Those edits stay on screen, and
   * the next save compares them with what they were based on.
   */
  follow(live: T[], records: StoredRecord<T>[], snapshot: Map<string, string>, sent: Change<T>[],
    holders: Map<string, string | undefined>, events: FollowEvents<T>) {
    const stored = new Map(records.map(record => [record.value.id, record]))
    const changes = new Map(sent.map(change => [change.id, change]))
    const previous = this.tracks
    const moved = new Set<string>()
    this.tracks = new Map()
    // Revisions given out after this save took its snapshot, such as a Pending Save's.
    const since = (id: string) => {
      const lineage = previous.get(id)?.lineage ?? []
      const change = changes.get(id)
      return lineage.slice(change ? lineage.indexOf(change.revision) + 1 : 1)
    }
    const track = (record: StoredRecord<T>) => {
      const { id } = record.value
      const later = since(id)
      this.track(record, later, later.length ? previous.get(id)?.sent : undefined)
    }
    for (const item of [...live]) {
      const { id } = item
      const [holder, record, change] = [holders.get(id), stored.get(id), changes.get(id)]
      const edited = snapshot.get(id) !== fingerprint(toRaw(item))
      const copy = holder && holder !== id ? stored.get(holder) : undefined
      if (copy) {
        item.id = copy.value.id
        this.track(copy, since(id))
        moved.add(id)
        events.moved(item)
      } else if (edited && holder && record) {
        track(record)
        this.kind.follow(item, change!.value!, record.value)
      } else if (edited) {
        const known = previous.get(id)
        if (known) this.tracks.set(id, known)
      } else if (!record) {
        live.splice(live.indexOf(item), 1)
        events.removed(id)
      } else {
        const before = cuts(item)
        track(record)
        overwrite(item, record.value)
        if (before !== cuts(item)) events.replaced(item)
      }
    }
    for (const record of records) {
      const { id } = record.value
      if (this.tracks.has(id)) continue
      if (snapshot.has(id) && !moved.has(id)) {
        // Deleted here during the save. The next one deletes it, unless another tab changed it.
        if (holders.get(id) === id) track(record)
        else this.tracks.set(id, previous.get(id)!)
        continue
      }
      const index = live.findIndex(item => (this.tracks.get(item.id)?.position ?? -Infinity) > record.position)
      live.splice(index < 0 ? live.length : index, 0, plain(record.value))
      this.track(record)
    }
  }
}

interface FollowEvents<T> {
  /** The edits on screen are in a record of their own now. */
  moved(item: T): void
  removed(id: string): void
  replaced(item: T): void
}

// Keep the original database and object store so existing Breakdowns stay accessible.
const objectStore = 'kv'

export function browserLocalStore(events: LocalEvents) {
  const transact = openKv(databaseName, objectStore)
  const breakdowns = new Collection(breakdownKind)
  const library = new Collection(libraryKind)
  const folders = new Collection(folderKind)
  const ownKey = tabPrefix + newId()
  /** The Pending Save this tab wrote and has not yet stored. */
  let ownPending: { raw: string; revisions: string[] } | undefined

  function discardPendingSave(raw: string) {
    // Another tab may have replaced this copy in the meantime.
    for (const key of pendingKeys()) if (localStorage.getItem(key) === raw) localStorage.removeItem(key)
  }

  function changesIn(live: LocalData): Changes {
    return { breakdowns: breakdowns.changes(live.breakdowns), library: library.changes(live.library), folders: folders.changes(live.folders) }
  }

  /** For what has no content but its name, such as a move. */
  function keepBoth<T extends { id: string }>(records: Records<T>, change: Change<T>, before: Set<string>) {
    const holder = records.apply(change, before.has(change.revision))
    return holder === competes ? records.keepBoth(change) : holder
  }

  /** `before` has the revisions that were already stored once. */
  function applyChanges(values: Map<string, unknown>, changes: Changes, before: Set<string>) {
    const store = <T extends { id: string }>(kind: Kind<T>, list: Change<T>[], apply = (records: Records<T>, change: Change<T>) =>
      keepBoth(records, change, before)) => {
      const records = new Records(kind, values)
      // Checks every record before the first one is written.
      records.all()
      return new Map(list.map(change => [change.id, apply(records, change)]))
    }
    const applyBreakdown = (records: Records<Breakdown>, change: Change<Breakdown>) => {
      const late = lateEdit(values, change)
      if (late === 'drop') return undefined
      const holder = records.apply(change, before.has(change.revision))
      if (holder === competes) {
        // The stored version stays on screen, and the user chooses.
        wait(values, change)
        return undefined
      }
      if (late && holder) takeOut(values, change)
      return holder
    }
    return { breakdowns: store(breakdownKind, changes.breakdowns, applyBreakdown), library: store(libraryKind, changes.library), folders: store(folderKind, changes.folders) }
  }

  /** Bring in old lists and Pending Saves. Returns the IDs of moves that were kept beside another one. */
  function recover(values: Map<string, unknown>, saves: PendingSave[], seed: boolean) {
    const copies = importOldLists(values, { pending: saves.find(save => !save.changes)?.data, seed })
    for (const { key, changes } of saves) {
      if (!changes) continue
      // It can still be in localStorage after it was stored, and its tab can write the same edits again.
      const before = storedFrom(values, key)
      const isNew = <T>(change: Change<T>) => !before.has(change.revision)
      const holders = applyChanges(values, {
        breakdowns: changes.breakdowns.filter(isNew), library: changes.library.filter(isNew), folders: changes.folders.filter(isNew),
      }, before)
      noteStored(values, key, revisions(changes), pendingKeys)
      for (const [id, holder] of holders.library) if (holder && holder !== id) copies.push(holder)
    }
    settleChoices(values)
    nameBreakdowns(values)
    keepFolders(values)
    clearExpired(values)
    return copies
  }

  const contents = (values: Map<string, unknown>) => ({
    breakdowns: new Records(breakdownKind, values).all(), library: new Records(libraryKind, values).all(),
    folders: new Records(folderKind, values).all(), trash: trashedItems(values), choices: choices(values),
  })

  type Outcome = ReturnType<typeof contents> & { holders: ReturnType<typeof applyChanges>; copies: string[] }
  /** For a backup, so it has every version. */
  const data = (stored: ReturnType<typeof contents>): LocalData => ({
    breakdowns: [...stored.breakdowns.map(record => record.value), ...asBreakdowns(stored.choices)], library: stored.library.map(record => record.value),
    folders: stored.folders.map(record => record.value),
  })
  const nothing = (): Changes => ({ breakdowns: [], library: [], folders: [] })

  let waiting = new Set<string>()
  function show(live: LocalData, outcome: Outcome, snapshots: { [K in keyof LocalData]: Map<string, string> }, sent: Changes) {
    const replaced = new Set<string>()
    const before = waiting
    waiting = new Set(outcome.choices.map(choice => choice.of))
    events.applying(() => {
      breakdowns.follow(live.breakdowns, outcome.breakdowns, snapshots.breakdowns, sent.breakdowns, outcome.holders.breakdowns, {
        moved: () => {}, removed: events.removed,
        // While the user has a choice to make, and right after it, there is no Cut mode to stop.
        replaced: item => { if (!before.has(item.id) && !waiting.has(item.id)) replaced.add(item.id) },
      })
      library.follow(live.library, outcome.library, snapshots.library, sent.library, outcome.holders.library, {
        moved: events.moveConflict, removed: () => {}, replaced: () => {},
      })
      folders.follow(live.folders, outcome.folders, snapshots.folders, sent.folders, outcome.holders.folders, {
        moved: () => {}, removed: () => {}, replaced: () => {},
      })
      // Made from an earlier page's edits.
      for (const id of outcome.copies) {
        const entry = live.library.find(item => item.id === id)
        if (entry) events.moveConflict(entry)
      }
    })
    if (replaced.size) events.cutsReplaced(replaced)
    events.waiting(outcome.choices)
    events.trashed(outcome.trash)
  }

  return {
    /**
     * Fill `live` from storage. Migrates old data and recovers every Pending Save in
     * the same transaction, so an interrupted load can simply run again.
     */
    async load(live: LocalData): Promise<boolean> {
      const pending = pendingKeys().map(key => ({ key, raw: localStorage.getItem(key)! })).filter(item => item.raw !== null)
      const parsed = pending.map(({ key, raw }) => {
        const save = parsePendingSave(key, raw)
        if (!save) throw new PendingSaveRecovery(raw)
        return save
      })
      let saved
      let readable: LocalData | undefined
      try {
        saved = await transact(values => {
          const copies = recover(values, parsed, true)
          const stored = contents(values)
          readable = data(stored)
          return { ...stored, copies, holders: { breakdowns: new Map(), library: new Map(), folders: new Map() } }
        })
      } catch (error) {
        // Everything was read, but the browser refused to store the result.
        if (readable) throw new PendingSaveRecovery(parsed[0]?.raw, readable, { cause: error })
        if (!parsed.length) throw error
        // The same rules as in storage, so every tab's edits are in the backup.
        const values = rebuildRecords(parsed)
        recover(values, parsed, false)
        throw new PendingSaveRecovery(parsed[0].raw, data(contents(values)), { cause: error })
      }
      show(live, saved.result, { breakdowns: new Map(), library: new Map(), folders: new Map() }, nothing())
      // One that stays behind is recognized next time.
      try { parsed.forEach(save => discardPendingSave(save.raw)) } catch { /* storage unavailable */ }
      return saved.wrote
    },

    /**
     * Store what changed in `live` and show what other tabs stored. Returns whether
     * anything was written. `older` also takes edits from tabs running an older version.
     * `change` deletes, restores or chooses something in the same transaction, after this tab's edits.
     */
    async sync(live: LocalData, older = false, change?: ExtraChange): Promise<boolean> {
      const pending = ownPending
      const sent = changesIn(live)
      const snapshots = {
        breakdowns: breakdowns.snapshot(live.breakdowns), library: library.snapshot(live.library), folders: folders.snapshot(live.folders),
      }
      const { result, wrote } = await transact(values => {
        if (!isMigrated(values)) return undefined
        const copies = older ? importOldLists(values, { seed: false }) : []
        const holders = applyChanges(values, sent, storedFrom(values, ownKey))
        noteStored(values, ownKey, [...new Set([...revisions(sent), ...pending?.revisions ?? []])], pendingKeys)
        if (sent.library.length) markSeeded(values)
        change?.(values, (id, revision) => breakdowns.has(id, revision))
        settleChoices(values)
        keepFolders(values)
        clearExpired(values)
        return { ...contents(values), copies, holders }
      })
      if (!result) {
        // Storage was emptied under this tab, by an older version's reset or by the browser.
        // That says nothing about these items, so write them again.
        breakdowns.forget()
        library.forget()
        folders.forget()
        await transact(values => importOldLists(values, { seed: false }))
        return this.sync(live, older, change)
      }
      show(live, result, snapshots, sent)
      if (pending) {
        discardPendingSave(pending.raw)
        if (ownPending === pending) ownPending = undefined
      }
      return wrote
    },

    /** Whether `live` is exactly what this tab last loaded or stored. */
    unchanged: (live: LocalData) => breakdowns.unchanged(live.breakdowns) && library.unchanged(live.library)
      && folders.unchanged(live.folders),
    isStored: (breakdown: Breakdown) => breakdowns.stored(breakdown),

    /**
     * Synchronous, for a page that may not live to finish a transaction. Returns whether everything unsaved is
     * kept: storage can be full.
     */
    writePendingSave(live: LocalData): boolean {
      const changes = changesIn(live)
      if (!changes.breakdowns.length && !changes.library.length && !changes.folders.length) return true
      const changed = <T extends { id: string }>(items: T[], list: Change<T>[]) => items.filter(item => list.some(change => change.id === item.id))
      const bare = <T>(list: Change<T>[]) => list.map(change => ({ ...change, value: undefined }))
      const recorded = { breakdowns: bare(changes.breakdowns), library: bare(changes.library), folders: bare(changes.folders) }
      const kept = {
        breakdowns: breakdowns.kept(changes.breakdowns), library: library.kept(changes.library), folders: folders.kept(changes.folders),
      }
      // Everything, so a backup can be made from it if IndexedDB fails. Only the edits if that doesn't fit.
      const everything = { plans: live.breakdowns, library: live.library, folders: live.folders, changes: recorded, kept }
      const edits = {
        plans: changed(live.breakdowns, changes.breakdowns), library: changed(live.library, changes.library),
        folders: changed(live.folders, changes.folders), changes: recorded, kept: { breakdowns: {}, library: {}, folders: {} },
      }
      for (const contents of [everything, edits]) {
        try {
          const raw = JSON.stringify(contents)
          localStorage.setItem(ownKey, raw)
          ownPending = { raw, revisions: revisions(changes) }
          return true
        } catch {
          // IndexedDB may still succeed when the synchronous fallback is full.
        }
      }
      return false
    },
    discardPendingSave,

    /**
     * Store a new Breakdown that isn't on screen yet. Returns it with a URL no other uses, and the
     * records of its folders that this tab didn't have, made here or by another tab.
     */
    async add(breakdown: Breakdown): Promise<{ breakdown: Breakdown; folders: LocalFolder[] }> {
      const { result } = await transact(values => {
        if (!isMigrated(values)) importOldLists(values, { seed: false })
        const records = new Records(breakdownKind, values)
        records.add(breakdownKind.fit(plain(breakdown), records.others(breakdown.id), true)!)
        keepFolders(values)
        const record = records.get(breakdown.id)!
        const above = new Records(folderKind, values).all().filter(({ value }) => isInside(record.value.folder ?? [], value.path))
        return { record, above }
      })
      breakdowns.track(result.record)
      const unknown = result.above.filter(({ value }) => !folders.knows(value.id))
      unknown.forEach(record => folders.track(record))
      return { breakdown: plain(result.record.value), folders: unknown.map(record => plain(record.value)) }
    },

    /** Delete a Breakdown only if it is still exactly `saved`, here and in storage. */
    async removeSaved(saved: Breakdown, stillCurrent: () => boolean): Promise<void> {
      await transact(values => {
        const records = new Records(breakdownKind, values)
        const record = records.get(saved.id)
        if (!record || fingerprint(record.value) !== fingerprint(saved) || choicesFor(values, saved.id).length || pendingKeys().length || !stillCurrent()) {
          throw Error('Local revision changed')
        }
        records.delete(saved.id)
      })
      breakdowns.untrack(saved.id)
    },

    async reset(): Promise<void> {
      const { result: others } = await transact(values => {
        const kept = [...trashRecords(values), ...choiceRecords(values)]
        clearRecords(values)
        return kept
      })
      // If the rest fails, everything on screen is new again and the next save restores it.
      breakdowns.forget()
      library.forget()
      folders.forget()
      try {
        pendingKeys().forEach(key => localStorage.removeItem(key))
        ownPending = undefined
        localStorage.removeItem(settingsKey)
        localStorage.removeItem(openFolderKey)
      } catch (error) {
        await transact(values => others.forEach(([key, value]) => values.set(key, value)))
        throw error
      }
    },
  }
}
