import type { Schema } from './examine'
import { oldDraft, oldFile, oldPendingSave, oldWork } from './unversioned'

/*
 * Every kind of data that has a version of its own, and what leads from each version to the next. ADR 0004 says who owns
 * which, what is in it and when a version changes. To change a format, add a step here and its old data to
 * `__tests__/oldFormats.ts`.
 *
 * These are the versions that will be written. Nothing writes them yet, except the first one of `marker` (#127, #128).
 */

/** For data that had only one format until it got a version. */
const plain: Schema = { marker: 'version', first: 1, intake: input => input, steps: [] }

/** Exports, backups and Drive documents. `schemaVersion: 1` stands for several formats, so 2 is the first that says which. */
export const file: Schema = { marker: 'schemaVersion', first: 2, intake: oldFile, steps: [] }

/** A stored Breakdown, move or folder, with its revision. The version belongs to the record. Inside `value` it would count as an edit. */
export const breakdownRecord = plain
export const moveRecord = plain
export const folderRecord = plain
/** The records in these two have versions of their own. */
export const choice = plain
export const trashEntry = plain
/** The `records` entry. Every version of the app that has it refuses another number, which keeps older tabs from writing. */
export const localMarker: Schema = { ...plain, intake: () => undefined }
export const pendingSave: Schema = { ...plain, intake: oldPendingSave }

/** What a draft adds to the document in it. `schemaVersion` there is the version of the document. */
export const draft: Schema = { marker: 'draftVersion', first: 1, intake: oldDraft, steps: [] }
export const work: Schema = { ...plain, intake: oldWork }
/** What was asked of Drive: Videos and folders. */
export const claim = plain
/** What is remembered of a shared Breakdown. Video cleanup relies on it, so it isn't only a cache. */
export const sharedEntry = plain
