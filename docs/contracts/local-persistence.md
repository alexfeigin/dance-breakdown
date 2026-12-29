# Local persistence

How Local Breakdowns, Local Folders, the Move Library and the Pending Save survive reloads,
failures, resets and edits in several tabs. Code: [`store.ts`](../../src/composables/store.ts) (loading, autosave and reset),
[`localStore.ts`](../../src/lib/local/localStore.ts) (the transactions),
[`localRecords.ts`](../../src/lib/local/localRecords.ts) (the format and
the rules for combining edits), [`localCollection.ts`](../../src/lib/local/localCollection.ts)
(what this tab changed, and showing what others did), [`localChoices.ts`](../../src/lib/local/localChoices.ts) (versions that wait for the user),
[`pendingSaves.ts`](../../src/lib/local/pendingSaves.ts), [`localMarker.ts`](../../src/lib/local/localMarker.ts) (the old lists) and
[`localUpgrade.ts`](../../src/lib/local/localUpgrade.ts) (records of earlier formats).
The states an edit can be in are in [`editState.ts`](../../src/lib/breakdown/editState.ts), here and in Drive.

## Storage format

The names are legacy and part of the format. Renaming any of them strands
every saved Breakdown, so a change here is a migration. What has a version, what earlier versions of the app do with
a newer one, and how data is upgraded is in [ADR 0004](../adr/0004-give-stored-data-explicit-versions.md).

- IndexedDB database `wcs-sequence-planner`, object store `kv`
  ([ADR 0003](../adr/0003-store-each-local-item-separately.md)):
  - `breakdown:<id>` and `move:<id>`: one record per Breakdown and per move in
    the Move Library, `{ version, revision, history, position, value }`. Unknown fields and
    keys are kept.
  - `folder:<id>`: the same kind of record for each [Local Folder](#folders), with the value `{ id, path }`.
  - `choice:<id>`: `{ version, id, of, record }`, a version of the Breakdown `of` that [waits for the user](#two-versions), with its whole record. Older versions of the app ignore it.
  - `trash:<id>`: [what one deletion took away](trash.md#on-this-browser).
  - `records`: marks the migration as done, what was taken from the old lists, and
    the revisions last stored for each tab (`stored`).
  - `plans` (the Breakdowns) and `library`: the lists older versions read and
    write. This version reads them and never changes them, except on reset.
- localStorage `wcs-sequence-planner:pending:<tab>`: one tab's Pending Save,
  JSON `{ version, plans, library, folders, changes, kept }`. One without `folders` is still read. `changes` names the edited items and
  the revisions they were based on, and `kept` the revisions of the others. If
  everything doesn't fit, `plans`, `library` and `folders` hold only the edited items.
- localStorage `wcs-sequence-planner:pending`: a Pending Save from an older
  version, `{ plans, library }` with everything and no revisions.
- localStorage `wcs-sequence-planner:settings` (preferences), `wcs-sequence-planner:folder`
  (the Local Folder shown last, also removed by a reset) and
  `wcs-sequence-planner:drive:…` (Drive folder IDs, see
  [Drive Workspace](drive-workspace.md)). The prefixes live in
  [`storageKeys.ts`](../../src/lib/storageKeys.ts).
- IndexedDB database `dance-breakdown-drive`: [remembered Drive listings and previews](drive-workspace.md#remembered-across-reloads).
- IndexedDB databases `dance-breakdown-work` and `dance-breakdown-work-files`: [unfinished work with Drive](drive-documents.md#when-something-interrupts-drive-work)
  and the video files it still has to send. A reset empties both, except for work that this version of the app can't read.
- Exports and backups (`transfer.ts`) have `schemaVersion: 2`. They keep the `app: 'wcs-sequence-planner'` envelope and
  `plans` field so that every backup ever exported still imports. `folders` lists the paths of all
  Local Folders, and each Breakdown has its own `folder`.

**Which versions a browser has:** paste [`scripts/stored-versions.js`](../../scripts/stored-versions.js) into the console on the app's page. It counts
the entries of each kind by version, also those about Drive and [the documents there](drive-documents.md#upgrading-an-earlier-format), without titles, IDs or text, and changes nothing. It also works when the app couldn't read its data. Something that still has no version after the
app has loaded, except in the old lists, is an entry that the app doesn't understand.

## Desired behaviour

**Reading**
- A missing collection gets its first-run default: no Breakdowns, and the
  starter Move Library. An empty array stays empty.
- Every valid Pending Save is recovered on load, item by item, under the
  [rules for several tabs](#several-tabs). It is removed after IndexedDB accepts
  the result.
- **An edit is stored once.** It keeps its revision each time it is sent, and the
  transaction that stores it notes that revision for its tab. If the same edit
  comes again, from a Pending Save that could not be removed or from its own tab
  after another page recovered it, what is stored by then stands, even if the item
  was deleted. Anything typed since is a new edit. A tab is remembered as long as
  its Pending Save is still there, and otherwise among the last 500.
- **What an earlier version stored is upgraded** in the transaction that finds it: on load, with each save, and when something is restored.
  It keeps its IDs, revisions, order and dates. Until that transaction is stored, the old data is there unchanged. Current data isn't written again. A tab with an
  earlier version can go on storing its format, and that is upgraded the next time.
- **What isn't understood stays as it is**, whether it is damaged or from a later version of the app. A record, the marker or a Pending Save like that stops the
  app, as below. A version that waits for a choice, or something in the trash, isn't shown, and the rest works.
  Each write checks this again, because another tab can have a later version. So nothing that isn't understood is replaced or deleted, also not by a reset.
- A failed read never leads to a write. When IndexedDB rejects, holds an
  invalid collection, or the Pending Save is damaged, the app stops before
  autosave or page-hide saving is registered. No view mounts, and reset is
  refused.
- From that stopped state the freshest copy stays reachable:
  - **Data that was read but could not be stored**, such as a migration without
    enough space, downloads as an importable backup.
  - **Valid Pending Saves while IndexedDB fails** download the same way, combined
    under the same rules, so the backup has every tab's edits and both versions
    where they compete, one titled “… (other version)”. It also has both if tabs knew different saved versions and
    nothing tells which is newer. The copy says to reload first, because importing into a browser
    that has recovered duplicates every Breakdown.
  - **A damaged Pending Save** downloads as raw text. It can be discarded after
    confirmation, and only if no other tab has replaced it meanwhile.

**Writing**
- Edits autosave after a short debounce. A save writes only the items this tab
  changed. When the page is hidden with unsaved edits, a Pending Save is written
  synchronously before the IndexedDB write starts.
- **A save that fails is tried again** by itself, first after 2 s and then at longer intervals up to a minute, until it works. A
  [message](messages.md) says so, and the status says that the changes aren't saved yet, or are **Only in this tab** if the Pending Save couldn't be written either.
  Closing the tab warns only then.
- An edit that is undone while its save is still running counts as a change until
  the outcome is known, so the Pending Save holds the undone state. If the edit
  never reached storage, undoing it doesn't compete with another tab.
- A tab removes its Pending Save only after a successful IndexedDB write that
  includes it. A copy from another tab stays.
- Each save, removal or reset is one transaction that reads the current records,
  compares revisions and writes. They run one at a time. If a stored record is
  damaged, nothing is written.

**A new Breakdown**
- **It is kept once something is in it**, as [in Drive](drive-documents.md#create-in-drive), where that is defined. Leaving it empty, or
  reloading, drops it without a trace in the trash, and a reload goes to the library. That includes typing something and removing it again. Moving between its screens keeps it.
- **A URL counts as something**, whether the user chose it or leaving a title made it.
- Closing the tab on an empty one leaves it as “New Breakdown”.

**Questions**
- Deleting forever, reset and discarding a damaged Pending Save ask first. Cancel has the focus, and Escape cancels.
  [Delete](trash.md) doesn't ask, because it can be undone.
  If one of them or an import fails, a [message](messages.md) says so and what to do.

**Copies from Drive**
- [Save locally](drive-documents.md#saving-a-copy) adds an ordinary Local Breakdown
  with fresh IDs, a unique URL, its [folder](#folders) and the Video’s file name.
- The recording is downloaded before anything is stored. Success is reported
  only after IndexedDB accepts the write. Until then autosave and the Pending
  Save never see the copy, so a failed one cannot return after a reload.
- Cancel or Disconnect stores nothing if the copy's own write has not started,
  even while it waits for another write. Once that write starts, the copy is
  kept and reported as saved.
- The player reads the cached Drive bytes without copying them into memory. It
  holds them independently of the Google grant, so Disconnect, expiry and
  eviction leave it playing. Closing the Video, deleting the copy or reset
  frees them. Closing the tab frees them too, but bytes that outlived a
  Disconnect stay on disk until the next cache cleanup.
- The file also goes to the browser's downloads. After a reload the session URL
  is gone, and the player asks for that file like any other local recording.

**Reset**
- **Reset local data** deletes Local Breakdowns, Local Folders, this browser's [Trash](trash.md), the Move Library, the Pending Save,
  preferences and unfinished work with Drive. It keeps Drive folder IDs and ends the Drive session, like
  Disconnect: the remembered connection, listings and previews are forgotten
  before the page reloads. Local players release cached Drive recordings first,
  so those are cleared as well.
- What this version of the app [doesn't understand](#desired-behaviour) stays. If that is a record, or the marker, nothing is reset. Unfinished work with Drive that it doesn't understand stays, and doesn't stop the reset. A Pending Save like that is offered for download after the reload.
- If any part of reset fails, autosave resumes with the current in-memory
  data, so the half-cleared storage is written back.
- Other open tabs drop what they had not edited. A tab running an older version
  cannot bring the deleted items back by saving its list, only items edited there
  since.

## Folders

Local Breakdowns can be in Local Folders. Code:
[`folders.ts`](../../src/lib/breakdown/folders.ts) (paths and names), [`localFolders.ts`](../../src/composables/localFolders.ts)
(creating and moving) and [`LocalLibrary.vue`](../../src/components/LocalLibrary.vue).

- **A path is a list of names** in the Breakdown's `folder` field, from the top level down, so a name may
  contain a slash. The field is left out at the top level. Old data has none and opens there.
- **Every folder has a record**, not only empty ones. The transaction that stores a path adds the
  missing records, so a folder stays when its last Breakdown is moved, deleted or saved to Drive.
- **Deleting** a folder moves it to the [Trash](trash.md) with everything in it.
- **Names** that differ only in capitals or surrounding spaces are one folder. Creating a second one, or
  moving a folder to where its name is taken, is refused.
- **Moving** is done from the menu or by [dragging a tile](drive-workspace.md#dragging-tiles), and offers [Undo](trash.md#undo). Undo changes nothing if the item was moved or deleted since,
  and says so if the name is taken by now. It changes neither the content, the time of the last edit nor the URL. Moving a folder moves
  everything in it.
- **`..`** is the first tile inside every folder and goes up one level.
- **The open folder** is remembered in this browser. It is shown again after opening a Breakdown and after a reload, as far as
  it still exists. **Create** beside **On this browser** and **Duplicate** use the folder on screen and the original's folder.
- **Search** covers every folder and names the one each result is in.
- **Import** reuses folders that exist here and creates the others. An old backup, a single Breakdown and a damaged
  path open at the top level.
- **A single export and the `.breakdown` file in Drive** never contain the path.
- **Save to Google Drive** uses [the same path there](drive-documents.md#destination-folder). **Save locally** keeps the
  path of a Breakdown the user owns. One owned by someone else, outside the library or in a folder that Drive
  won't show goes to the top level. If the path can't be read because of the connection, nothing is saved.
- Videos on this browser have no library and no folders.

## Several tabs

A tab reads what others stored when they announce a save, when it becomes visible
and with each of its own saves. The same rules apply to a recovered Pending Save,
and to Breakdowns and moves one at a time.

| Situation | Result |
| --- | --- |
| Tabs changed different items | Both are saved. |
| Another tab changed it, no unsaved edits here | This tab shows the newer version. Following it is not an edit. |
| Both tabs changed it | The stored version stays, and the other one is stored beside it. The user [chooses one](#two-versions). |
| Deleted in one tab, edited in the other | The edited version is kept, and leaves the [Trash](trash.md). |
| Only the URL or the folder changed in one of them | Both changes are combined. If both moved it, the later save decides. |
| Both tabs created the same folder | One folder. |

- For a move in the Move Library both names are kept. Two new entries with the same name become one.
- If two tabs give different Breakdowns the same URL, the one stored later gets a
  number. The tab keeps showing the Breakdown it had open.
- A changed Segment order or Cut from another tab ends an open Cut session,
  because its undo history no longer fits. Other Breakdowns changed in the same
  update make no difference.
- If all storage was emptied under an open tab, the tab writes its data again.

### Two versions

A Breakdown never becomes two by itself. If it was changed in two places, the version that was stored first stays and the other waits beside it.

- **Until the user chooses, nothing of either is lost or changed**, also after a reload. The Breakdown opens in View mode with a panel that shows for each version when it was
  edited and what differs. It can't be edited or saved to Drive meanwhile. Its tile says **Two versions**.
- **Keep this version** asks first, and says that the other one goes. There is no way to keep both here. A backup from before the choice has both.
- What the user hasn't seen isn't dropped: if either version changed since the panel showed it, the choice does nothing and the panel shows the new one.
- [Deleting](trash.md) takes both to the trash and back. A URL or folder that changed in only one of them needs no choice.

**Older versions.** The first load creates the records from `plans` and `library`
in one transaction. If it is interrupted, nothing was written and the next load
starts over. Tabs still running an older version keep writing the lists. Their
new edits are taken on load and when a tab becomes visible. A Breakdown edited in both
versions waits for [the user's choice](#two-versions), and the old tab's later edits replace the version that waits.
They know no folders, so an edit from one leaves the Breakdown where it is. Deletions there are not followed, because a stale list looks the same. A Pending
Save in the old format wins over the list, but one older than what is stored
waits for the user's choice.

## What isn't protected

- Nothing stops two tabs from editing the same Local Breakdown. Hearing about each other's saves in time avoids most conflicts.
- Clearing the browser's data, or the browser making room, removes everything on this browser that isn't in a backup. Changes marked **Only in this tab** are
  lost with the tab.
- Local video files last until the page is closed or reloaded. Breakdowns and backups keep the file
  name, and the editor asks for the file again. A file over the
  [size limit](drive-documents.md#video-size-limit) is refused.

Tests: [Write a Breakdown on this browser](../testing.md#write-a-breakdown-on-this-browser), [Several tabs and conflicts](../testing.md#several-tabs-and-conflicts), [Backup, and moving between browser and Drive](../testing.md#backup-and-moving-between-browser-and-drive), [Find and organise](../testing.md#find-and-organise).
