import { newId } from '../ids'
import { currentVersion, isObject, upgraded } from '../migration/examine'
import { choice as schema } from '../migration/schemas'
import { breakdownKind, contains, currentRecord, newRecord, nowhere, Records, same, type Change, type StoredRecord } from './localRecords'
import type { Breakdown } from '../breakdown/types'

/*
 * A Local Breakdown that was changed in two places. The version stored first stays the Breakdown, and the other one
 * waits here, in a `choice:<id>` record, until the user chooses. Nothing is merged, and no second Breakdown is made.
 * Tabs with a version of the app that doesn't know the key leave it alone. Like `localRecords`, this works on the
 * contents of one transaction.
 */

export interface Choice {
  version: number
  id: string
  /** The Breakdown that this is the other version of. */
  of: string
  /** The version that waits. Its `value` has the ID of the Breakdown too. */
  record: StoredRecord<Breakdown>
}

const prefix = 'choice:'

/** A stored choice in the current format with the record in it, the very object if it already is. Undefined if either isn't understood. */
export function currentChoice(input: unknown): Choice | undefined {
  const choice = upgraded(schema, input, (value): value is Choice => isObject(value) && typeof value.id === 'string' && typeof value.of === 'string')
  const record = choice && currentRecord(breakdownKind, choice.record)
  if (!record || record.value.id !== choice.of) return undefined
  return record === choice.record ? choice : { ...choice, record }
}

/** The same for what is stored under `key`, which has to be the one for its ID. */
export function choiceAt(key: string, stored: unknown) {
  const choice = currentChoice(stored)
  return choice && key === prefix + choice.id ? choice : undefined
}

/** Every version that waits, newest first. A damaged record is left out and stays as it is. */
export const choices = (values: Map<string, unknown>) => [...values]
  .flatMap(([key, value]) => choiceAt(key, value) ?? [])
  .sort((a, b) => b.record.value.updatedAt - a.record.value.updatedAt || (a.id < b.id ? -1 : 1))
export const choicesFor = (values: Map<string, unknown>, of: string) => choices(values).filter(choice => choice.of === of)

export function putChoice(values: Map<string, unknown>, choice: Omit<Choice, 'version'>) {
  let { id } = choice
  // One that isn't understood has this ID. It stays as it is.
  while (values.has(prefix + id) && !choiceAt(prefix + id, values.get(prefix + id))) id += '+'
  values.set(prefix + id, { ...choice, id, version: currentVersion(schema) })
}
/** The user has nothing to choose between if only the time, the URL or the folder differ. */
const sameContent = (a: Breakdown, b: Breakdown) => same({ ...a, ...nowhere, updatedAt: 0 }, { ...b, ...nowhere, updatedAt: 0 })

/** Keep an edit that competes with the stored version. Edits that went on from one that waits replace it, so a tab has one version at most. */
export function wait(values: Map<string, unknown>, { id: of, copyId: id, value, revision, lineage }: Change<Breakdown>) {
  if (choicesFor(values, of).some(({ record }) => contains(record, revision))) return
  const { position } = new Records(breakdownKind, values).get(of)!
  putChoice(values, { id, of, record: newRecord(breakdownKind, { revision, history: lineage.slice(-20), position, value: value! }) })
}

/** The same for an edit from a tab that runs an older version. That tab knows no revisions, so its newest version stands for all of them. */
export function waitFromOldList(values: Map<string, unknown>, of: string, value: Breakdown) {
  const { position } = new Records(breakdownKind, values).get(of)!
  putChoice(values, { id: 'old:' + of, of, record: newRecord(breakdownKind, { revision: newId(), history: [], position, value }) })
}

/**
 * The user chose. The other version goes, but its revisions are remembered, so a Pending Save that still has it
 * doesn't ask again. `seen` is the revision of the stored version that the user compared it with. Returns whether
 * both versions were still what the user saw.
 */
export function choose(values: Map<string, unknown>, id: string, waiting: boolean, seen: { waiting: string; stored: (revision: string) => boolean }) {
  const choice = choiceAt(prefix + id, values.get(prefix + id))
  if (!choice || choice.record.revision !== seen.waiting) return false
  const records = new Records(breakdownKind, values)
  const stored = records.get(choice.of)
  if (!stored || !seen.stored(stored.revision)) return false
  settle(values, choice, stored, waiting)
  return true
}

function settle(values: Map<string, unknown>, { id, of, record }: Choice, stored: StoredRecord<Breakdown>, waiting: boolean) {
  const records = new Records(breakdownKind, values)
  const revisions = [...record.history, record.revision]
  if (waiting) {
    // It stays where the user put it meanwhile. Only the content was chosen.
    const { slug, folder } = stored.value
    const { folder: _, ...value } = record.value
    records.put({ ...value, slug, ...folder && { folder } }, stored.position, newId(), revisions)
  } else {
    values.set(breakdownKind.prefix + of, { ...stored, history: [...new Set([...stored.history.slice(-10), ...revisions.slice(-10)])] })
  }
  values.delete(prefix + id)
}

/** Whatever no longer needs an answer: both versions say the same, or the stored one was deleted and the edited one outlives that. */
export function settleChoices(values: Map<string, unknown>) {
  const records = new Records(breakdownKind, values)
  for (const choice of choices(values)) {
    const { id, of, record } = choice
    const stored = records.get(of)
    if (!stored) {
      records.put(breakdownKind.fit(record.value, records.others(of), true)!, record.position, record.revision, record.history)
      values.delete(prefix + id)
    } else if (sameContent(stored.value, record.value)) settle(values, choice, stored, false)
  }
}

/** Take the versions of a Breakdown that wait out of here, such as to the trash with it. */
export function takeChoices(values: Map<string, unknown>, of: string) {
  const taken = choicesFor(values, of)
  taken.forEach(({ id }) => values.delete(prefix + id))
  return taken
}

/** The versions that wait, as Breakdowns of their own. Only for a backup, where nobody can choose. */
export const asBreakdowns = (waiting: readonly Choice[]) => waiting.map(({ record }) => breakdownKind.copy(record.value, newId()))

/** For a reset that fails halfway. */
export const choiceRecords = (values: Map<string, unknown>) => [...values].filter(([key]) => key.startsWith(prefix))
