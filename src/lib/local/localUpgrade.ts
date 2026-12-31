import { choiceAt } from './localChoices'
import { upgradeMarker } from './localMarker'
import { breakdownKind, folderKind, libraryKind, recordAt } from './localRecords'
import { entryAt } from './localTrash'

/*
 * Brings what earlier versions of the app stored to the current format (ADR 0004). Another tab can have stored
 * something else since the last transaction, so this is part of every one.
 */

const current = (key: string, stored: unknown) => recordAt(breakdownKind, key, stored) ?? recordAt(libraryKind, key, stored)
  ?? recordAt(folderKind, key, stored) ?? choiceAt(key, stored) ?? entryAt(key, stored)

/**
 * Within a transaction, so all of it is stored or nothing. What is current stays the same object, which isn't written.
 * What isn't understood stays too, and whoever reads it decides whether the app can go on. Throws if a later version
 * of the app took over, or if the data is of a version that isn't read any more.
 */
export function upgradeStored(values: Map<string, unknown>) {
  upgradeMarker(values)
  for (const [key, stored] of values) {
    const upgraded = current(key, stored)
    if (upgraded && upgraded !== stored) values.set(key, upgraded)
  }
}
