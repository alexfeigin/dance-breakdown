import { choiceAt } from './localChoices'
import { entryAt } from './localTrash'
import { breakdownKind, folderKind, libraryKind, Records, same } from './localRecords'
import { currentVersion, isObject, upgraded } from '../migration/examine'
import { localMarker } from '../migration/schemas'
import { seedLibrary } from '../breakdown/seed'

/*
 * The marker beside the records, which every transaction checks first. Like `localRecords`, this works on the contents
 * of one transaction.
 */

/** Marks that the records exist, so "no records" can be told from "never used" and from data that isn't read any more. */
interface Marker {
  /** Another one stops every version of the app that has this check (ADR 0004). */
  version: number
  /** False until the Move Library has had its first-run contents. */
  seeded: boolean
  /** By Pending Save key: the revisions last stored for that tab, newest tab last. */
  stored?: Record<string, string[]>
}
const markerKey = 'records'
/** Where versions before ADR 0003 kept everything. Not read any more. They are never changed, except by a reset. */
const retiredKeys = ['plans', 'library']

function readMarker(values: Map<string, unknown>) {
  const stored = values.get(markerKey)
  if (stored === undefined) {
    // It isn't an unused browser, so nothing may be begun here.
    if (retiredKeys.some(key => values.has(key))) throw Error('Local data of a version that is not read any more')
    return undefined
  }
  const marker = upgraded(localMarker, stored, (value): value is Marker => isObject(value) && typeof value.seeded === 'boolean'
    && (value.stored === undefined || isObject(value.stored)))
  if (!marker) throw Error('Invalid local data')
  return marker
}

/** Whether there is a marker. Throws if another version of the app has to read this data. */
export const isStarted = (values: Map<string, unknown>) => !!readMarker(values)

/** Stores the marker in the current format, which keeps every earlier version of the app from writing. */
export function upgradeMarker(values: Map<string, unknown>) {
  const marker = readMarker(values)
  if (marker && marker !== values.get(markerKey)) values.set(markerKey, marker)
}

/** Check every record, and make sure that there is a marker. `seed` allows the first-run Move Library. */
export function start(values: Map<string, unknown>, seed: boolean) {
  const marker = readMarker(values)
  const library = new Records(libraryKind, values)
  for (const records of [new Records(breakdownKind, values), library, new Records(folderKind, values)]) records.all()
  if (seed && !marker?.seeded) {
    for (const entry of seedLibrary()) if (libraryKind.fit(entry, library.others(entry.id), true)) library.add(entry)
  } else if (marker) return
  values.set(markerKey, { ...marker, version: currentVersion(localMarker), seeded: true })
}

/** Delete everything that this version understands. */
export function clearRecords(values: Map<string, unknown>) {
  start(values, false)
  const marker = readMarker(values)!
  // The records were just checked. What waits or is in the trash can be damaged or from a later version, and stays then.
  const known = [breakdownKind, libraryKind, folderKind].map(kind => kind.prefix)
  for (const [key, value] of [...values]) {
    if (retiredKeys.includes(key) || known.some(prefix => key.startsWith(prefix)) || choiceAt(key, value) || entryAt(key, value)) values.delete(key)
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
