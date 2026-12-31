# Give stored data explicit versions and one migration module

Stored data changed its format several times without saying so. `schemaVersion` has been 1 since the first release, although songs, tempo, URLs, folders and the removal of YouTube came later. Readers therefore guessed from the fields, each in its own place. Every kind of stored data now gets a version of its own, and [`src/lib/migration/`](../../src/lib/migration/examine.ts) is the only place that knows earlier formats ([#125](https://github.com/alexfeigin/dance-breakdown/issues/125)).

This record sets the rules. Local data, exports and backups have their versions since [#127](https://github.com/alexfeigin/dance-breakdown/issues/127), and Drive documents, drafts and work with Drive since [#128](https://github.com/alexfeigin/dance-breakdown/issues/128). The readers of everything before that went with [#130](https://github.com/alexfeigin/dance-breakdown/issues/130), except the one for exports.

## The supported baseline

**What is read is what 038ef5c (31 December 2026) wrote, and everything since.** Its formats are current, except for the `records` marker and unfinished work, which have one step each. A draft or unfinished work from then can still name the checksum of a document with `schemaVersion: 1`. If that document was upgraded since, the app no longer knows that it is the same: the user chooses between the draft and Drive, and what an earlier try left counts as changed. Nothing is overwritten or lost. [#129](https://github.com/alexfeigin/dance-breakdown/issues/129) checked the accounts and browsers in use before the older readers went. The tables below say “before #130” where they describe releases from before then.

| Data from before that | What the app does |
| --- | --- |
| Exports and backups with `schemaVersion: 1`, and the bare lists from before there was an app | Imports them, for as long as the app exists. People keep these files. |
| Drive documents with `schemaVersion: 1` | Refuses them, and leaves them as they are. Downloaded, such a file can still be imported. |
| Drafts, records, Pending Saves, unfinished work, claims and shared entries without a version | Never uses or replaces them. What each owner does then is under [the rules](#the-rules). |
| The old lists `plans` and `library` | Ignores them beside a marker. Without one, loading stops, so that they aren't taken for an unused browser, and nothing is reset either. Beside a marker, a reset removes them. |

**Adding a migration** needs no decision beyond the change of the format itself: [a new format is a new version](#the-rules), with its step. **Retiring one is the owner's decision**, after the check under [Retiring](#retiring-old-writers-and-readers), and it moves this baseline.

## What is stored

“Lost” says what happens if the data goes. The owners are in the [coding standards](../../CODING_STANDARDS.md#side-effect-ownership), and the keys and fields in the [local](../contracts/local-persistence.md#storage-format) and [Drive](../contracts/drive-documents.md) contracts.

| Data | Breakdowns in it | Version field, first version | Lost |
| --- | --- | --- | --- |
| Exports and backups | `plans` | `schemaVersion`, 2 | The user's own file. Never rewritten. |
| Drive document | `plans`, exactly one | `schemaVersion`, 2 | Work |
| `breakdown:`, `move:` and `folder:` records | `value` | `version` on the record, 1 | Work |
| `choice:` record | a whole record | `version`, 1, and the record has its own | Work |
| `trash:` record | whole records, also in its `choices` | `version`, 1, and each record has its own | Work, for 30 days |
| `records` marker | none | `version`, 1, now 2 | Nothing can be loaded or saved |
| Old lists `plans` and `library` | all | none. Not read any more | Nothing. They were imported |
| Pending Save | `plans`, and `base` in each of `changes.breakdowns` | `version`, 1 | Work |
| Draft of a Drive Breakdown | the document in it | `draftVersion`, 1, beside the document's `schemaVersion` | Work |
| Unfinished work | none | `version`, 1, now 2 | Files made twice, or work that doesn't go on |
| Claims on Videos and folders | none | `version`, 1 | Files made twice |
| Kept video files | none | none. Only bytes, named by their work | The file has to be chosen again |
| `stopped:` and `finished:` notes | none | none. A bare time, and the key says what it means | Stopped work goes on |
| Remembered shared Breakdowns | none | `version`, 1 | Video cleanup can miss a use, so this isn't only a cache |
| Remembered previews | `plan` | none. Their key changes with the version of documents | Nothing. Drive has it. |
| Remembered listings, folders and Recent, cached Videos | none | none | Nothing |
| `deletedAt` of files in Drive's trash (`appProperties`) | none | none. A bare time | The date in the Trash view |
| Workspace folder IDs | none | none. A bare ID | The app looks for the folders again |
| The Google grant, preferences, the open folder, drafts this tab wrote | none | none | A sign-in, a preference or a question |

- **What has no version** is either a bare value, whose key says what it is, or replaceable. A reader checks it and does without if it doesn't fit. If its format changes, it gets a new key or is dropped, never migrated.
- **A stored record keeps its own version** when it moves to the trash or waits for a choice, because it comes back unchanged. If one in there can't be read, the whole entry stays as it is. Any other Breakdown has the version of what it is in, so a change to Breakdowns is a new version of each of those.
- **A preview stands in for the document** if its checksum matches Drive's: `openDocument` then doesn't download or check anything. So a preview has to be checked like the document before a version decision relies on it, and [no earlier app may find one of a later format](#interruptions-and-versions-of-the-app-side-by-side).

## The rules

- **A version says only which format it is.** `revision` and `history` say which edit a record holds, and a checksum which bytes a file has. The version of a record is outside `value`, because everything in `value` is compared, digested and exported.
- **A new format is a new version**, also if it only adds a field. It comes with a step from the version before, and with an example of the old data made by the old code.
- **Only `intake` may look at the shape**, and only exports have one, for `schemaVersion: 1` and bare lists. Any other data without a version is `unrecognized`. Any other number that no version has is `unrecognized`. The formats it knows are in [`unversioned.ts`](../../src/lib/migration/unversioned.ts), and that list is closed. It has the exports that releases on `master` and `drive-key-setup` wrote, not every commit in between. A YouTube link isn't in it, because the owner says that no Breakdown has one (#96).
- **`examine` answers**, and never writes. The owner of the data then acts within its own transaction, lock, lease and rights:

  | Answer | What the owner does |
  | --- | --- |
  | `current` | Uses it. Writes nothing. |
  | `older` | Uses the upgraded value, and stores it if it may write. Otherwise the upgrade is pending. |
  | `newer`, `damaged`, `unrecognized` | Leaves the stored data as it is and says so. Never guesses, resets or overwrites. |

- **An upgrade isn't an edit.** It keeps IDs, the times of edits, `revision` and `history`.
- **An upgrade gives the same result everywhere**, so it uses no clock and no new IDs. Two tabs or browsers that upgrade the same data store the same bytes.

## Interruptions, and versions of the app side by side

**An interrupted upgrade** leaves the old data or the new, because the owner replaces it in one transaction or one upload. The next read answers `older` again. Old data in `localStorage` is removed only after its replacement is stored. An upload whose answer was lost is recognized by its checksum, like any other.

**A new checksum isn't somebody's edit.** Upgrading a Drive document changes its bytes. So the next version of documents has to bring back what #128 had and #130 removed because nothing used it: an upgrade when somebody who may edit opens the document, and drafts and claims that follow it. They may follow only when it is known that this very revision was upgraded, by the checksum that the content had in the earlier format. Otherwise it is a change in Drive like any other, and the user is asked. That code is in [038ef5c](https://github.com/alexfeigin/dance-breakdown/blob/038ef5c/src/composables/driveSync.ts).

**Another tab can still run an earlier version of the app.** What that does with a version it doesn't know:

| Data | An earlier version of the app | So |
| --- | --- | --- |
| Drive document | Refuses another `schemaVersion` when it downloads one. A tab that has the Breakdown open sees another checksum before it saves | Safe with the two rules below |
| Remembered preview | Takes one whose checksum matches for the document, without downloading that. **It would then save its own format over the later one** | Needs a new key |
| Draft | Refuses another `schemaVersion`. Releases from before this record ignore `draftVersion`, later ones refuse it too | Safe if `schemaVersion` changes too, otherwise needs a new key |
| `records` marker | Refuses another `version`: loading stops, and a save fails and stays in the Pending Save. One write ignores it, see below | This is the fence |
| Records, `choice:`, `trash:` | Ignores the version. An edit **keeps the new version and stores the value in its own format** | Needs the fence |
| Pending Save | Ignores the version, and recovers it in a transaction that reads the marker | Needs the fence |
| Unfinished work, claims, shared entries | Releases from before #128 ignore the version. Later ones refuse another one, and then send nothing | Safe with a new version, stored before anything goes on |

- **The first versions needed no fence.** They named the format that the app already wrote, so what an earlier tab stored was right.
- **#130 raised the marker to 2**, with no other change of format. The app no longer reads the lists and the data without versions that earlier releases could still write, so those releases have to stop. Every release with the marker does, and its edits wait in Pending Saves in a format that is still read, if it is from after #127.
- **#130 raised unfinished work to 2** for the same reason. The marker doesn't guard it, and the fields are the same, but a note beside the database now says only `finished` for work that finished. Earlier releases look only for `stopped`, and would send it again, over newer content. `loadWork` and `beginWork` store the new version before anything goes on or ends, so they refuse it.
- **A later version that an earlier app could get wrong** raises the version of the `records` marker in the same transaction that stores the first upgraded record. Old tabs then stop saving, and their edits wait in Pending Saves, which the new version reads. Tabs from before [ADR 0003](0003-store-each-local-item-separately.md) don't know the marker. They write only the old lists, which nothing reads any more. #129 found none in use.
- **One write passed the fence** in releases before this record. When a save to Drive ends, `removeSaved` deleted the local Breakdown without reading the marker. It does so only if the stored `value` is exactly what Drive confirmed, so nothing is lost: an upgrade that changed the value isn't deleted, and a version that waits for a choice becomes the Breakdown. Later releases read the marker there too. Every new write to these records has to.
- **Previews of a new document version get a new key**, in the same release that first writes such documents, which was `/document-2/` instead of `/document/`. Earlier apps ignore keys they don't know, so they download the document and refuse it, also after going back to an earlier release. Checking previews in the new release isn't enough, because it is the earlier one that would trust them.
- **An upload that an earlier app already began can still land** on an upgraded document, because Drive can't refuse it ([#116](https://github.com/alexfeigin/dance-breakdown/issues/116)). The document then has the earlier format again, with that tab's edits. So a document is examined each time it is opened. One that has the earlier format again is upgraded again, or refused once that format is retired. If somebody edited the upgraded one in between, those edits are lost as in any such race.
- **Nothing but records may be in the work database.** The app removes entries there that have no recent `at`, so a version marker of its own would go.

This limits what ADR 0003 says about unknown fields. They are kept, but a field that describes the value can then be wrong.

**Old backups** are read for as long as the app exists, and never rewritten. Releases from before #125 refuse an export with `schemaVersion: 2` and say that a newer version made it.

**Going back to an earlier release** stops local loading there, because the marker was raised. Nothing is lost by it. Drive documents and drafts with version 2 don't open there, and stay as they are, as long as their previews have a new key. A release that writes a new version is therefore repaired by a newer one, not by going back.

## Retiring old writers and readers

There is no promise to read what every development build stored.

- **An old writer of local records is retired** when the marker is raised, except for the harmless removal above. Without a fence, a tab can stay open for any length of time, so its writes have to stay readable.
- **An old writer of Drive documents is never retired by the version alone.** It needs the new `schemaVersion` and the new key for previews, and after that only an upload that had already begun can still arrive. So the reader of the earlier format stays until no tab or browser with an earlier release is left. #129 confirmed that for version 1.
- **A reader of old data goes** only after the accounts and browsers in use were opened and checked ([#129](https://github.com/alexfeigin/dance-breakdown/issues/129)), with the backups that people keep accounted for. That happened for everything before the [baseline](#the-supported-baseline). `intake` for exports stays because of those backups.
- **The module stays**, with the versions, the steps and the old data.
- **Old links** aren't stored data, and have rules of their own.

## Consequences

A change of format now takes a version, a step, an example and a look at the table above. In return, code outside the module handles one format only. Three things there look like earlier formats and aren't:

- Remembered shared Breakdowns can have only an ID and a key, also with version 1, because their upgrade couldn't add the rest.
- `localRecords.ts` knows the title “(conflicting copy)”, and `slug.ts` “New breakdown”, which are content.
- `pendingSaves.ts` still finds the Pending Save that all tabs once shared, to offer it for download instead of passing over it.

A Drive document gets a new checksum with every new version, so opening it for writing costs one upload.
