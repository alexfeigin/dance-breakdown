import { currentVersion, isObject, upgraded } from '../migration/examine'
import { trashEntry } from '../migration/schemas'
import { currentChoice, putChoice, takeChoices, type Choice } from './localChoices'
import { isInside, samePath, spelled, type FolderPath, type LocalFolder } from '../breakdown/folders'
import { newId } from '../ids'
import { breakdownKind, currentRecord, folderKind, Records, same, type Change, type Kind, type StoredRecord } from './localRecords'
import type { Breakdown } from '../breakdown/types'
import { breakdownTitle } from '../wording'

/*
 * The trash of this browser. What was deleted leaves its collection in the same transaction in which
 * it gets a `trash:<id>` record, so it is always in exactly one of the two. Tabs with a version that
 * doesn't know the key leave it alone. Like `localRecords`, this works on the contents of one transaction.
 */

/** One deletion: a Breakdown, or a folder with everything in it. Whole records, so that late edits from another tab are still recognized. */
export interface TrashEntry {
  version: number
  id: string
  deletedAt: number
  /** The path of a deleted folder. */
  folder?: string[]
  breakdowns: StoredRecord<Breakdown>[]
  folders: StoredRecord<LocalFolder>[]
  /** Other versions of these Breakdowns that waited for a choice. */
  choices?: Choice[]
}
/** What the app shows of an entry. */
export interface TrashedItem { id: string; name: string; folder: boolean; deletedAt: number }

/** As Google Drive does, so both sides behave the same. */
export const keptFor = 30 * 24 * 60 * 60_000
const prefix = 'trash:'

/** The entry itself. What is in it has versions of its own. */
const validEntry = (value: unknown): value is TrashEntry => isObject(value) && typeof value.id === 'string' && Number.isFinite(value.deletedAt)
  && Array.isArray(value.breakdowns) && Array.isArray(value.folders) && (value.choices === undefined || Array.isArray(value.choices))
  && (value.folder ? folderKind.valid({ id: value.id, path: value.folder }) : value.breakdowns.length === 1)

/** The very list if everything in it is current. Undefined if something isn't understood. */
function currentList<T>(list: T[], current: (item: unknown) => T | undefined) {
  const next = list.map(current)
  if (next.some(item => item === undefined)) return undefined
  return next.some((item, i) => item !== list[i]) ? next as T[] : list
}

/** A stored entry in the current format with everything in it, the very object if it already is. Undefined if any of it isn't understood. */
function currentEntry(input: unknown): TrashEntry | undefined {
  const entry = upgraded(trashEntry, input, validEntry)
  if (!entry) return undefined
  const breakdowns = currentList(entry.breakdowns, item => currentRecord(breakdownKind, item))
  const folders = currentList(entry.folders, item => currentRecord(folderKind, item))
  const choices = entry.choices && currentList(entry.choices, currentChoice)
  if (!breakdowns || !folders || (entry.choices && !choices)) return undefined
  if (breakdowns === entry.breakdowns && folders === entry.folders && choices === entry.choices) return entry
  return { ...entry, breakdowns, folders, choices }
}

/** The same for what is stored under `key`, which has to be the one for its ID. */
export function entryAt(key: string, stored: unknown) {
  const entry = currentEntry(stored)
  return entry && key === prefix + entry.id ? entry : undefined
}

/** One that is damaged or from a later version is left out, and stays as it is. It must not keep the rest of the app from working. */
const entries = (values: Map<string, unknown>) =>
  [...values].flatMap(([key, value]) => entryAt(key, value) ?? [])

export const trashedItems = (values: Map<string, unknown>): TrashedItem[] => entries(values)
  .sort((a, b) => b.deletedAt - a.deletedAt)
  .map(({ id, deletedAt, folder, breakdowns }) => ({
    id, deletedAt, folder: !!folder, name: folder ? folder.at(-1)! : breakdownTitle(breakdowns[0].value.title),
  }))

const put = (values: Map<string, unknown>, entry: Omit<TrashEntry, 'version'>) =>
  values.set(prefix + entry.id, { ...entry, version: currentVersion(trashEntry) })

/** Move a Breakdown to the trash. Returns whether it did: only the version this tab `knows` is deleted. */
export function trashBreakdown(values: Map<string, unknown>, id: string, knows: (revision: string) => boolean, entryId: string) {
  const records = new Records(breakdownKind, values)
  const record = records.get(id)
  if (!record || !knows(record.revision)) return false
  put(values, { id: entryId, deletedAt: Date.now(), breakdowns: [record], folders: [], choices: takeChoices(values, id) })
  records.delete(id)
  return true
}

/** Move a folder to the trash with everything in it, also what another tab just put there. */
export function trashFolder(values: Map<string, unknown>, path: FolderPath, entryId: string) {
  const breakdowns = new Records(breakdownKind, values)
  const folders = new Records(folderKind, values)
  const inside = {
    breakdowns: breakdowns.all().filter(({ value }) => value.folder && isInside(value.folder, path)),
    folders: folders.all().filter(({ value }) => isInside(value.path, path)),
  }
  if (!inside.breakdowns.length && !inside.folders.length) return false
  put(values, { id: entryId, deletedAt: Date.now(), folder: [...path], ...inside, choices: inside.breakdowns.flatMap(({ value }) => takeChoices(values, value.id)) })
  inside.breakdowns.forEach(({ value }) => breakdowns.delete(value.id))
  inside.folders.forEach(({ value }) => folders.delete(value.id))
  return true
}

/**
 * Put everything of an entry back: in its old folder or, if that is gone, at the top level. What is there
 * by now stays as it is. A URL that is taken gets a number, a folder with the same name gets the contents,
 * and a Breakdown that another tab goes on editing waits for the user's choice, or stops an `undo`.
 * Returns where it is now, or nothing if it wasn't restored.
 */
export function restoreEntry(values: Map<string, unknown>, id: string, undo = false): { folder: string[]; moved: boolean } | undefined {
  const entry = entryAt(prefix + id, values.get(prefix + id))
  if (!entry) return undefined
  const breakdowns = new Records(breakdownKind, values)
  const folders = new Records(folderKind, values)
  if (undo && entry.breakdowns.some(({ value }) => breakdowns.get(value.id))) return undefined
  const known = [...folders.all().map(({ value }) => value.path), ...breakdowns.all().flatMap(({ value }) => value.folder ? [value.folder] : [])]
  const from = entry.folder ?? entry.breakdowns[0].value.folder ?? []
  const parent = entry.folder ? from.slice(0, -1) : from
  const moved = parent.length > 0 && !known.some(path => isInside(path, parent))
  const kept = moved ? parent.length : 0
  const place = (path: FolderPath) => spelled(path.slice(kept), known)

  for (const record of entry.folders) {
    const path = place(record.value.path)
    if (folders.all().some(({ value }) => samePath(value.path, path))) continue
    const value = { ...record.value, path, id: folders.get(record.value.id) ? newId() : record.value.id }
    returnRecord(values, folderKind, record, value)
  }
  for (const record of entry.breakdowns) {
    const { folder, ...rest } = record.value
    const path = place(folder ?? [])
    const placed: Breakdown = path.length ? { ...rest, folder: path } : rest
    if (breakdowns.get(placed.id)) putChoice(values, { id: newId(), of: placed.id, record: { ...record, value: placed } })
    else returnRecord(values, breakdownKind, record, breakdownKind.fit(placed, breakdowns.others(placed.id), true)!)
  }
  entry.choices?.forEach(choice => putChoice(values, choice))
  values.delete(prefix + id)
  return { folder: place(parent), moved }
}

/** An unchanged record keeps its revision, so a tab that still has it loaded sees no other version. */
function returnRecord<T extends { id: string }>(values: Map<string, unknown>, kind: Kind<T>, record: StoredRecord<T>, value: T) {
  if (value.id === record.value.id) values.set(kind.prefix + value.id, record)
  if (!same(value, record.value)) new Records(kind, values).put(value, record.position, newId())
}

/** Returns whether it is gone. One that isn't understood by now stays. */
export function deleteForever(values: Map<string, unknown>, id: string) {
  const key = prefix + id
  if (values.has(key) && !entryAt(key, values.get(key))) return false
  values.delete(key)
  return true
}

export function clearExpired(values: Map<string, unknown>) {
  for (const { id, deletedAt } of entries(values)) if (Date.now() - deletedAt > keptFor) values.delete(prefix + id)
}

/**
 * What an edit means for a Breakdown that is in the trash. `drop` nothing new: it stays deleted. `continue`:
 * the edits go on from the deleted version, so they bring it back. Undefined: it isn't there, or the edits
 * began with another version, so the deleted one stays there too.
 */
export function lateEdit(values: Map<string, unknown>, { id, value, lineage, revision }: Change<Breakdown>): 'drop' | 'continue' | undefined {
  if (!value || values.has(breakdownKind.prefix + id)) return undefined
  const records = entries(values).flatMap(entry => entry.breakdowns).filter(record => record.value.id === id)
  if (records.some(record => same(record.value, value) || record.revision === revision || record.history.includes(revision))) return 'drop'
  return records.some(record => lineage.includes(record.revision)) ? 'continue' : undefined
}

/** A Breakdown came back through later edits, so the trash doesn't need the version they began with. */
export function takeOut(values: Map<string, unknown>, { id, lineage }: Change<Breakdown>) {
  for (const entry of entries(values)) {
    const breakdowns = entry.breakdowns.filter(record => record.value.id !== id || !lineage.includes(record.revision))
    if (breakdowns.length === entry.breakdowns.length) continue
    const [back, choices] = [entry.choices?.filter(({ of }) => of === id), entry.choices?.filter(({ of }) => of !== id)]
    back?.forEach(choice => putChoice(values, choice))
    if (entry.folder) put(values, { ...entry, breakdowns, choices })
    else values.delete(prefix + entry.id)
  }
}

/** For a reset that fails halfway. */
export const trashRecords = (values: Map<string, unknown>) => [...values].filter(([key]) => key.startsWith(prefix))
