import { choiceAt } from './localChoices'
import { isMigrated } from './localMarker'
import { breakdownKind, folderKind, libraryKind, recordAt } from './localRecords'
import { entryAt } from './localTrash'

/*
 * Brings what earlier versions of the app stored to the current format (ADR 0004). A tab with an earlier version can
 * store more at any time, so this is part of every transaction, not only of the first one.
 */

const current = (key: string, stored: unknown) => recordAt(breakdownKind, key, stored) ?? recordAt(libraryKind, key, stored)
  ?? recordAt(folderKind, key, stored) ?? choiceAt(key, stored) ?? entryAt(key, stored)

/**
 * Within a transaction, so all of it is stored or nothing. What is current stays the same object, which isn't written.
 * What isn't understood stays too, and whoever reads it decides whether the app can go on. Throws if a later version
 * of the app took over.
 */
export function upgradeStored(values: Map<string, unknown>) {
  isMigrated(values)
  for (const [key, stored] of values) {
    const upgraded = current(key, stored)
    if (upgraded && upgraded !== stored) values.set(key, upgraded)
  }
}
