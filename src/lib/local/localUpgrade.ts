import { currentChoice } from './localChoices'
import { isMigrated } from './localMarker'
import { breakdownKind, currentRecord, folderKind, libraryKind } from './localRecords'
import { currentEntry } from './localTrash'

/*
 * Brings what earlier versions of the app stored to the current format (ADR 0004). A tab with an earlier version can
 * store more at any time, so this is part of every transaction, not only of the first one.
 */

const formats: Array<[prefix: string, current: (stored: unknown) => unknown]> = [
  [breakdownKind.prefix, stored => currentRecord(breakdownKind, stored)],
  [libraryKind.prefix, stored => currentRecord(libraryKind, stored)],
  [folderKind.prefix, stored => currentRecord(folderKind, stored)],
  ['choice:', currentChoice],
  ['trash:', currentEntry],
]

/**
 * Within a transaction, so all of it is stored or nothing. What is current stays the same object, which isn't written.
 * What isn't understood stays too, and whoever reads it decides whether the app can go on. Throws if a later version
 * of the app took over.
 */
export function upgradeStored(values: Map<string, unknown>) {
  isMigrated(values)
  for (const [key, stored] of values) {
    const current = formats.find(([prefix]) => key.startsWith(prefix))?.[1](stored)
    if (current !== undefined && current !== stored) values.set(key, current)
  }
}
