import type { Schema } from './examine'
import { oldDraft, oldFile, oldPendingSave, oldWork } from './unversioned'

/*
 * Every kind of data that has a version of its own, and what leads from each version to the next. ADR 0004 says who owns
 * which, what is in it and when a version changes. To change a format, add a step here and its old data to
 * `__tests__/oldFormats.ts`.
 *
 * Drafts, unfinished work, claims and shared entries don't have theirs yet, and Drive documents are still written with `schemaVersion: 1` (#128).
 */

/** Without `intake`, for data that had only one format until it got a version. Each has steps of its own. */
const schema = (intake: Schema['intake'] = input => input): Schema => ({ marker: 'version', first: 1, intake, steps: [] })

/** Exports, backups and Drive documents. `schemaVersion: 1` stands for several formats, so 2 is the first that says which. */
export const file: Schema = { marker: 'schemaVersion', first: 2, before: [1], intake: oldFile, steps: [] }

/** A stored Breakdown, move or folder, with its revision. The version belongs to the record. Inside `value` it would count as an edit. */
export const breakdownRecord = schema()
export const moveRecord = schema()
export const folderRecord = schema()
/** The records in these two have versions of their own. */
export const choice = schema()
export const trashEntry = schema()
/** The `records` entry. Every version of the app that has it refuses another number, which keeps older tabs from writing. */
export const localMarker = schema(() => undefined)
export const pendingSave = schema(oldPendingSave)

/** What a draft adds to the document in it. `schemaVersion` there is the version of the document. */
export const draft: Schema = { marker: 'draftVersion', first: 1, intake: oldDraft, steps: [] }
export const work = schema(oldWork)
/** What was asked of Drive: Videos and folders. */
export const claim = schema()
/** What is remembered of a shared Breakdown. Video cleanup relies on it, so it isn't only a cache. */
export const sharedEntry = schema()
