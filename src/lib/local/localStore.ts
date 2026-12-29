import { isInside, type LocalFolder } from '../breakdown/folders'
import { newId } from '../ids'
import { openKv, type Transact } from '../kv'
import { currentVersion } from '../migration/examine'
import { pendingSave } from '../migration/schemas'
import { upgradeStored } from './localUpgrade'
import { asBreakdowns, choiceRecords, choices, choicesFor, settleChoices, wait, type Choice } from './localChoices'
import {
  breakdownKind, competes, fingerprint, folderKind, keepFolders, libraryKind, nameBreakdowns, Records,
  type Change, type Kind, type LocalData,
} from './localRecords'
import { clearRecords, importOldLists, isMigrated, markSeeded, noteStored, storedFrom } from './localMarker'
import { clearExpired, lateEdit, takeOut, trashedItems, trashRecords, type TrashedItem } from './localTrash'
import { databaseName, openFolderKey, settingsKey } from '../storageKeys'
import type { Breakdown, Move } from '../breakdown/types'
import { clone } from '../clone'
import { Collection } from './localCollection'
import {
  discardPendingSave, parsePendingSave, pendingKeys, PendingSaveRecovery, rebuildRecords, revisions, tabPrefix,
  type Changes, type PendingSave,
} from './pendingSaves'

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

// Keep the original database and object store so existing Breakdowns stay accessible.
const objectStore = 'kv'

export function browserLocalStore(events: LocalEvents) {
  const open = openKv(databaseName, objectStore)
  const transact: Transact = change => open(values => {
    upgradeStored(values)
    return change(values)
  })
  const breakdowns = new Collection(breakdownKind)
  const library = new Collection(libraryKind)
  const folders = new Collection(folderKind)
  const ownKey = tabPrefix + newId()
  /** The Pending Save this tab wrote and has not yet stored. */
  let ownPending: { raw: string; revisions: string[] } | undefined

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
      const version = currentVersion(pendingSave)
      const everything = { version, plans: live.breakdowns, library: live.library, folders: live.folders, changes: recorded, kept }
      const edits = {
        version,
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
        records.add(breakdownKind.fit(clone(breakdown), records.others(breakdown.id), true)!)
        keepFolders(values)
        const record = records.get(breakdown.id)!
        const above = new Records(folderKind, values).all().filter(({ value }) => isInside(record.value.folder ?? [], value.path))
        return { record, above }
      })
      breakdowns.track(result.record)
      const unknown = result.above.filter(({ value }) => !folders.knows(value.id))
      unknown.forEach(record => folders.track(record))
      return { breakdown: clone(result.record.value), folders: unknown.map(record => clone(record.value)) }
    },

    /** Delete a Breakdown only if it is still exactly `saved`, here and in storage. Like every write, not after a later version of the app took over. */
    async removeSaved(saved: Breakdown, stillCurrent: () => boolean): Promise<void> {
      await transact(values => {
        const records = new Records(breakdownKind, values)
        const record = records.get(saved.id)
        if (!isMigrated(values) || !record || fingerprint(record.value) !== fingerprint(saved) || choicesFor(values, saved.id).length || pendingKeys().length || !stillCurrent()) {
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
        // Another tab can have left one since that isn't understood. The next load asks what to do with it.
        for (const key of pendingKeys()) if (parsePendingSave(key, localStorage.getItem(key) ?? '')) localStorage.removeItem(key)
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
