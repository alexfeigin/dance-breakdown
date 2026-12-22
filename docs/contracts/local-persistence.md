# Local persistence

How Local Breakdowns, the Move Library and the Pending Save survive reloads,
failures and resets. Code: [`localStore.ts`](../../src/lib/localStore.ts) (the
storage adapter) and [`store.ts`](../../src/composables/store.ts) (loading,
autosave and reset). Terms are defined in the [glossary](../../GLOSSARY.md).

## Storage format

The names are legacy and part of the format. Renaming any of them strands
every saved Breakdown, so a change here is a migration.

- IndexedDB database `wcs-sequence-planner`, object store `kv`, keys `plans`
  (the Breakdowns) and `library`. Both keys are read and written together.
- localStorage `wcs-sequence-planner:pending`: the Pending Save, JSON
  `{ plans, library }`.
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
- A valid Pending Save takes precedence over IndexedDB. It is written to
  IndexedDB on load and then removed.
- A failed read never leads to a write. When IndexedDB rejects, holds an
  invalid collection, or the Pending Save is damaged, the app stops before
  autosave or page-hide saving is registered. No view mounts, and reset is
  refused.
- From that stopped state the freshest copy stays reachable:
  - **A valid Pending Save while IndexedDB fails** downloads as an importable
    backup. The copy says to reload first, because importing into a browser
    that has recovered duplicates every Breakdown.
  - **A damaged Pending Save** downloads as raw text. It can be discarded after
    confirmation, and only if no other tab has replaced it meanwhile.

**Writing**
- Edits autosave after a short debounce. When the page is hidden with unsaved
  edits, a Pending Save is written synchronously before the IndexedDB write
  starts.
- A tab removes the Pending Save only after a successful IndexedDB write, and
  only if the stored copy is the exact one this tab wrote or recovered. A
  copy from another tab stays.
- IndexedDB saves and removals run one at a time. Each save takes its snapshot when it starts, so
  an older snapshot never lands after a newer one from the same tab.

**Confirmation and Drive saves**
- Local deletion, reset and damaged Pending Save discard use an in-app
  dialog. Cancel receives focus first. Escape cancels without deleting data.
- A [private save](drive-documents.md) removes only the matching Local
  Breakdown in a read-write IndexedDB transaction. A Pending Save, a changed
  revision in either tab or a failed transaction keeps the browser copy.
  A successful removal skips the redundant whole-store autosave.

**Copies from Drive**
- [Save locally](drive-documents.md#saving-a-copy) adds an ordinary Local Breakdown
  with fresh IDs, a unique URL and the Video’s file name.
- The recording is downloaded before anything is stored. Success is reported
  only after IndexedDB accepts the write. Until then autosave and the Pending
  Save never see the copy, so a failed one cannot return after a reload. If the
  page is hidden meanwhile, the Pending Save lacks the copy. The copy is then
  written again to replace it before success is reported.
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

## Current limitations

- Tabs share one database and one Pending Save key. The tab that saves last
  wins.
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
adapter and store against an in-memory `idb-keyval`, and
[`e2e/local.spec.ts`](../../e2e/local.spec.ts) tests the visible workflows.
Test names describe the scenario, so search them for words such as `pending`,
`reset` or `legacy`.
