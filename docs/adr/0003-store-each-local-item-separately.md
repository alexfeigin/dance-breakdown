# Store each Local Breakdown and each move separately

> **Status:** the records are in use. The import of the old lists, and tabs that still write them, were retired with [#130](https://github.com/alexfeigin/dance-breakdown/issues/130): see the [supported baseline](0004-give-stored-data-explicit-versions.md#the-supported-baseline). What is said about them below is history.

The app saved all Local Breakdowns as one list and the Move Library as another. Every save replaced both, so a tab that had been open for a while deleted what other tabs had created ([#30](https://github.com/alexfeigin/dance-breakdown/issues/30)). Each item is now its own record with a revision. A save writes only the items its tab changed, and compares revisions and writes in one IndexedDB transaction. When two tabs changed the same item, both versions are kept, because we don't merge content ([#33](https://github.com/alexfeigin/dance-breakdown/issues/33)).

The records sit beside the old lists in the same database and object store: `breakdown:<id>`, `move:<id>` and a `records` marker. A database version upgrade would have been the usual way to add them, but a tab running the old version can block one for as long as it stays open.

A record is `{ revision, history, position, value }`. The revision stays outside `value`, so exports, backups and Drive files keep their format. `history` holds the last 20 revisions, which lets a tab recognize its own edits when another page recovered them from its Pending Save. A deleted record takes its history with it, so the marker also names the revisions last stored for each tab. Fields a version doesn't know are written back unchanged ([a limit of that](0004-give-stored-data-explicit-versions.md#interruptions-and-versions-of-the-app-side-by-side)), and keys it doesn't know are ignored. That left room for Local Folders without another migration.

We first expected the folder path to sit on the record. [#36](https://github.com/alexfeigin/dance-breakdown/issues/36) put it in `value` instead, as `folder`, because autosave, the Pending Save, conflicts and backups all carry `value`. It is taken out of single exports and Drive documents, so their format is unchanged.

[#85](https://github.com/alexfeigin/dance-breakdown/issues/85) added a trash the same way: one `trash:<id>` record per deletion, holding the whole records of what was deleted with their `revision` and `history`. That lets a late edit from another tab or a Pending Save recognize the version it goes on from. We could have marked the records as deleted in place, but older tabs would then show deleted items as live ones.

## Consequences

The old `plans` and `library` lists stay in the database after the migration, as they were. Going back to an earlier release therefore shows the data from before the migration, plus whatever tabs with that release wrote since. The text is stored twice, and a Breakdown deleted later stays in the old list until **Reset local data**, although the app no longer shows it.

A tab still running an old version keeps writing the old lists. The marker keeps a digest of every version of an item already taken from them, so new edits come in and deleted items don't return. An item missing from an old list is not treated as a deletion, because a stale list looks the same. Deleting a Breakdown in such a tab has no effect elsewhere.

The database can't be read by eye as two lists any more, and every write path has to go through the comparison in [`localRecords.ts`](../../src/lib/local/localRecords.ts).
