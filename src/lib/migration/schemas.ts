import { isObject, type Schema } from './examine'
import { oldFile } from './unversioned'

/*
 * Every kind of data that has a version of its own, and what leads from each version to the next. ADR 0004 says who owns
 * which, what is in it, which versions are still read and when a version changes. To change a format, add a step here and
 * its old data to `__tests__/oldFormats.ts`.
 */

/** Data without a version isn't read. */
const schema = (...steps: Schema['steps']): Schema => ({ marker: 'version', first: 1, steps })

/** Exports and backups. `schemaVersion: 1` stands for several formats, so 2 is the first that says which. People keep them, so all are read. */
export const file: Schema = { marker: 'schemaVersion', first: 2, before: [1], intake: oldFile, steps: [] }
/** Drive documents, also in a draft. They have the format of an export, but `schemaVersion: 1` isn't read any more. */
export const document: Schema = { ...file, before: undefined, intake: undefined }

/** A stored Breakdown, move or folder, with its revision. The version belongs to the record. Inside `value` it would count as an edit. */
export const breakdownRecord = schema()
export const moveRecord = schema()
export const folderRecord = schema()
/** The records in these two have versions of their own. */
export const choice = schema()
export const trashEntry = schema()
/**
 * The `records` entry. Every version of the app that has it refuses another number, which keeps older tabs from writing.
 * Version 1 also said what was `imported` from the lists of before ADR 0003.
 */
export const localMarker = schema(input => {
  const { imported, ...marker } = input as Record<string, unknown>
  return isObject(imported) ? marker : undefined
})
export const pendingSave = schema()

/** What a draft adds to the document in it. `schemaVersion` there is the version of the document. */
export const draft: Schema = { ...schema(), marker: 'draftVersion' }
/**
 * Unfinished work with Drive. In version 1, a `stopped` note was written for work that finished too. Builds with that
 * version look for no other note, and refuse a later version, so they never go on with work that finished here.
 */
export const work = schema(input => input)
/** What was asked of Drive: Videos and folders. */
export const claim = schema()
/** What is remembered of a shared Breakdown. Video cleanup relies on it, so it isn't only a cache. */
export const sharedEntry = schema()
