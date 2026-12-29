import { newId } from '../ids'
import { examine, isObject } from '../migration/examine'
import { pendingSave } from '../migration/schemas'
import { pendingKey } from '../storageKeys'
import { validList } from './localMarker'
import { breakdownKind, folderKind, libraryKind, newRecord, Records, same, type Change, type Kind, type LocalData } from './localRecords'

/*
 * Pending Saves: what a tab left in `localStorage` because its page may not live to finish a transaction. Reading them,
 * and what they say about the records from before their edits.
 */

/** What can still be saved to a file when loading failed: all data that could be read, or a damaged Pending Save as text. */
export class PendingSaveRecovery extends Error {
  constructor(readonly raw: string | undefined, readonly data?: LocalData, options?: ErrorOptions) {
    super(data ? 'Unable to read local data' : 'Invalid Pending Save', options)
  }
}

export type Changes = { [K in keyof LocalData]: Change<LocalData[K][number]>[] }

export interface PendingSave {
  key: string
  raw: string
  data: LocalData
  /** Missing in the format older versions write, which holds everything and says nothing about what changed. */
  changes?: Changes
  kept?: { [K in keyof LocalData]: Kept }
}

/** Revision and position of the items a tab had not changed, by ID. */
export type Kept = Record<string, [revision: string, position: number]>

const validKept = (kept: unknown) => !!kept && typeof kept === 'object'
  && Object.values(kept).every(item => Array.isArray(item) && typeof item[0] === 'string' && Number.isFinite(item[1]))

function validChanges(changes: unknown): changes is Change<never>[] {
  return Array.isArray(changes) && changes.every(change => typeof change?.id === 'string' && typeof change.revision === 'string'
    && typeof change.copyId === 'string' && Number.isFinite(change.position)
    && Array.isArray(change.lineage) && change.lineage.every((item: unknown) => typeof item === 'string'))
}

type Contents = Omit<LocalData, 'breakdowns'> & { plans: LocalData['breakdowns']; changes: Changes; kept?: PendingSave['kept'] }

const validLists = (value: unknown): value is Contents => isObject(value)
  && validList(breakdownKind, value.plans) && validList(libraryKind, value.library) && validList(folderKind, value.folders)
const validContents = (value: unknown): value is Contents => {
  if (!validLists(value)) return false
  const { changes, kept } = value
  return validChanges(changes?.breakdowns) && validChanges(changes.library) && validChanges(changes.folders)
    && (!kept || (validKept(kept.breakdowns) && validKept(kept.library) && validKept(kept.folders)))
}

export function parsePendingSave(key: string, raw: string): PendingSave | undefined {
  try {
    const examined = examine(pendingSave, JSON.parse(raw), key === pendingKey ? validLists : validContents)
    if (!('value' in examined)) return undefined
    const { plans: breakdowns, library, folders, changes, kept } = examined.value
    const data = { breakdowns, library, folders }
    if (key === pendingKey) return { key, raw, data }
    const values = <T extends { id: string }>(items: T[], list: Change<T>[]) =>
      list.map(change => ({ ...change, value: items.find(item => item.id === change.id) }))
    return {
      key, raw, data, kept,
      changes: { breakdowns: values(breakdowns, changes.breakdowns), library: values(library, changes.library), folders: values(folders, changes.folders) },
    }
  } catch {
    // Preserve the original bytes for manual recovery, including truncated JSON.
    return undefined
  }
}

// Each tab writes its own Pending Save. Older versions share `pendingKey`.
export const tabPrefix = pendingKey + ':'
export function pendingKeys() {
  const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!)
  return keys.filter(key => key === pendingKey || key.startsWith(tabPrefix)).sort()
}

export function discardPendingSave(raw: string) {
  // Another tab may have replaced this copy in the meantime.
  for (const key of pendingKeys()) if (localStorage.getItem(key) === raw) localStorage.removeItem(key)
}

export const revisions = ({ breakdowns, library, folders }: Changes) => [...breakdowns, ...library, ...folders].map(change => change.revision)

/**
 * The records as Pending Saves know them, from before their edits. Tabs can have
 * loaded different versions of an item. The newest is used, and an edit of another
 * one then competes with it like it would in storage. If it can't be told which of
 * two is newer, both are in the backup.
 */
export function rebuildRecords(saves: PendingSave[]) {
  const values = new Map<string, unknown>()
  const rebuild = <T extends { id: string }>(kind: Kind<T>, tabs: { items: T[]; changes: Change<T>[]; kept?: Kept }[]) => {
    const put = (value: T, position: number, revision: string) => values.set(kind.prefix + value.id, newRecord(kind, { revision, history: [], position, value }))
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
