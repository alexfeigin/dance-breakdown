# Local persistence

How Local Breakdowns, the Move Library and the Pending Save survive reloads,
failures, resets and edits in several tabs. Code:
[`localRecords.ts`](../../src/lib/localRecords.ts) (the format, the migration and
the rules for combining edits), [`localStore.ts`](../../src/lib/localStore.ts)
(what this tab changed, and the Pending Save) and
[`store.ts`](../../src/composables/store.ts) (loading, autosave and reset). Terms are defined in the [glossary](../../GLOSSARY.md).

## Storage format

The names are legacy and part of the format. Renaming any of them strands
every saved Breakdown, so a change here is a migration.

- IndexedDB database `wcs-sequence-planner`, object store `kv`
  ([ADR 0003](../adr/0003-store-each-local-item-separately.md)):
  - `breakdown:<id>` and `move:<id>`: one record per Breakdown and per Move
    Library entry, `{ revision, history, position, value }`. Unknown fields and
    keys are kept.
  - `records`: marks the migration as done, what was taken from the old lists, and
    the revisions last stored for each tab (`stored`).
  - `plans` (the Breakdowns) and `library`: the lists older versions read and
    write. This version reads them and never changes them, except on reset.
- localStorage `wcs-sequence-planner:pending:<tab>`: one tab's Pending Save,
  JSON `{ plans, library, changes, kept }`. `changes` names the edited items and
  the revisions they were based on, and `kept` the revisions of the others. If
  everything doesn't fit, `plans` and `library` hold only the edited items.
- localStorage `wcs-sequence-planner:pending`: a Pending Save from an older
  version, `{ plans, library }` with everything and no revisions.
- localStorage `wcs-sequence-planner:settings` (preferences) and
  `wcs-sequence-planner:drive:…` (Drive folder IDs, see
  [Drive Workspace](drive-workspace.md)). The prefixes live in
  [`storageKeys.ts`](../../src/lib/storageKeys.ts).
- Backups (`transfer.ts`) keep the `app: 'wcs-sequence-planner'` envelope and
  `plans` field so that every backup ever exported still imports.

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
- A failed read never leads to a write. When IndexedDB rejects, holds an
  invalid collection, or the Pending Save is damaged, the app stops before
  autosave or page-hide saving is registered. No view mounts, and reset is
  refused.
- From that stopped state the freshest copy stays reachable:
  - **Data that was read but could not be stored**, such as a migration without
    enough space, downloads as an importable backup.
  - **Valid Pending Saves while IndexedDB fails** download the same way, combined
    under the same rules, so the backup has every tab's edits and both versions
    where they compete. It also has both if tabs knew different saved versions and
    nothing tells which is newer. The copy says to reload first, because importing into a browser
    that has recovered duplicates every Breakdown.
  - **A damaged Pending Save** downloads as raw text. It can be discarded after
    confirmation, and only if no other tab has replaced it meanwhile.

**Writing**
- Edits autosave after a short debounce. A save writes only the items this tab
  changed. When the page is hidden with unsaved edits, a Pending Save is written
  synchronously before the IndexedDB write starts.
- An edit that is undone while its save is still running counts as a change until
  the outcome is known, so the Pending Save holds the undone state. If the edit
  never reached storage, undoing it doesn't compete with another tab.
- A tab removes its Pending Save only after a successful IndexedDB write that
  includes it. A copy from another tab stays.
- Each save, removal or reset is one transaction that reads the current records,
  compares revisions and writes. They run one at a time. If a stored record is
  damaged, nothing is written.

**Confirmation and Drive saves**
- Local deletion, reset and damaged Pending Save discard use an in-app
  dialog. Cancel receives focus first. Escape cancels without deleting data.
- A [private save](drive-documents.md) removes only the matching Local
  Breakdown in a read-write IndexedDB transaction. A Pending Save, a changed
  revision in either tab or a failed transaction keeps the browser copy.

**Copies from Drive**
- [Save locally](drive-documents.md#saving-a-copy) adds an ordinary Local Breakdown
  with fresh IDs, a unique URL and the Video’s file name.
- The recording is downloaded before anything is stored. Success is reported
  only after IndexedDB accepts the write. Until then autosave and the Pending
  Save never see the copy, so a failed one cannot return after a reload.
- Cancel or Disconnect stores nothing if the copy's own write has not started,
  even while it waits for another write. Once that write starts, the copy is
  kept and reported as saved.
- The player reads the cached Drive bytes without copying them into memory. It
  holds them independently of the Google grant, so Disconnect, expiry and
  eviction leave it playing. Closing the video, deleting the copy or reset
  frees them. Closing the tab frees them too, but bytes that outlived a
  Disconnect stay on disk until the next cache cleanup.
- The file also goes to the browser's downloads. After a reload the session URL
  is gone, and the player asks for that file like any other local recording.

**Reset**
- Reset deletes Local Breakdowns, the Move Library, the Pending Save and
  preferences. It keeps Drive folder IDs and ends the Drive session, like
  Disconnect: the remembered connection, listings and previews are forgotten
  before the page reloads. Local players release cached Drive recordings first,
  so those are cleared as well.
- If any part of reset fails, autosave resumes with the current in-memory
  data, so the half-cleared storage is written back.
- Other open tabs drop what they had not edited. A tab running an older version
  cannot bring the deleted items back by saving its list, only items edited there
  since.

## Several tabs

A tab reads what others stored when they announce a save, when it becomes visible
and with each of its own saves. The same rules apply to a recovered Pending Save,
and to Breakdowns and Move Library entries one at a time.

| Situation | Result |
| --- | --- |
| Tabs changed different items | Both are saved. |
| Another tab changed it, no unsaved edits here | This tab shows the newer version. Following it is not an edit. |
| Both tabs changed it | The stored version stays. This tab's edits become a [conflicting copy](../../GLOSSARY.md), and the user is told. |
| Deleted in one tab, edited in the other | The edited version is kept. |
| Only the URL changed in one of them | Both changes are combined. |

- A conflicting copy has new Breakdown and Segment IDs, the title “… (conflicting
  copy)” and a unique URL. A tab that was editing continues on the copy: the
  address bar follows, and the fields and a local video on screen stay as they
  are. Later edits go to the copy. For a Move Library entry both names are kept,
  without a suffix. Two new entries with the same name become one.
- If two tabs give different Breakdowns the same URL, the one stored later gets a
  number. The tab keeps showing the Breakdown it had open.
- A changed Segment order or Cut from another tab ends an open Cut session,
  because its undo history no longer fits. Other Breakdowns changed in the same
  update make no difference.
- If all storage was emptied under an open tab, the tab writes its data again.

**Older versions.** The first load creates the records from `plans` and `library`
in one transaction. If it is interrupted, nothing was written and the next load
starts over. Tabs still running an older version keep writing the lists. Their
new edits are taken on load and when a tab becomes visible. An item edited in both
versions becomes a conflicting copy, which the old tab's later edits then follow.
Deletions there are not followed, because a stale list looks the same. A Pending
Save in the old format wins over the list, but one older than what is stored
becomes a conflicting copy.

## Current limitations

- Two tabs that hear about each other's saves in time avoid most conflicts, but
  nothing stops both from editing the same Local Breakdown.
- After a conflict, a looping Segment keeps looping but its button shows it as
  stopped ([#41](https://github.com/alexfeigin/dance-breakdown/issues/41)).
- If one update brings several conflicts, only the last message is shown. All the
  copies are kept ([#44](https://github.com/alexfeigin/dance-breakdown/issues/44)).
- If localStorage is full, the Pending Save is skipped silently. IndexedDB may
  still succeed.
- Local video files last one session. Breakdowns and backups keep the file
  name, and the editor asks for the file again. Files over the
  [250 MB limit](drive-documents.md#video-size-limit) are refused without
  changing the saved name or replacing an active player. The
  [browser tests](../../e2e/library.spec.ts) cover oversized replacements.
- Import assigns fresh IDs. Keep remote identity (Drive file IDs) separate from
  local IDs when opening files.

## Tests

[`localStore.test.ts`](../../src/lib/__tests__/localStore.test.ts) tests the
adapter and store against an in-memory transaction store, and
[`e2e/local.spec.ts`](../../e2e/local.spec.ts) tests the visible workflows.
[`localTabs.test.ts`](../../src/lib/__tests__/localTabs.test.ts) opens several tabs
over the same storage for each rule above, the migration and Pending Saves.
[`e2e/tabs.spec.ts`](../../e2e/tabs.spec.ts) repeats the main ones with real tabs and
real IndexedDB.
Test names describe the scenario, so search them for words such as `pending`,
`reset` or `legacy`.
