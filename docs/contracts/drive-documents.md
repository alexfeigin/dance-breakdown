# Drive Breakdowns

[Issue #4](https://github.com/alexfeigin/dance-breakdown/issues/4) covers an explicit
save and a second browser opening the file through its own Drive session.

## Format and identity

The Drive file ID identifies the document. The filename is the title with `.breakdown`, and
[follows the title](#the-title-and-the-filename). A `.breakdown` is a UTF-8
JSON export of a single Breakdown (app `wcs-sequence-planner`, schemaVersion 1, kind
`plan`, one item in `plans`). The revision timestamp supplies `exportedAt` so
retrying unchanged content produces the same bytes. IDs, optional Cut times,
ordered Segments and annotations round-trip without local import normalization.
The Video field is null or
`{ "kind": "drive", "id": "…", "resourceKey": "…" }` with the key omitted
when absent. No Video bytes, grants or recipients are added. Local import
remains separate and creates fresh IDs. It does not restore Drive links.

## Saving

- **Save to Google Drive** identifies the account and asks for confirmation.
  A missing Video requires reselection. A Video is never detached as
  a way to continue a failed save.
- Before creating files, check that the target folder is owned and private.
  No permission, share, trash or source-file operations are issued.
  Checksum matching can reuse a downloadable owned Video in Videos.
  Cancelling a save interrupts the current listing request and stops paging
  without disconnecting the account.
  The Video and document each have their own generated ID and upload session.
- **A retry never makes a second file.** What an earlier try sent is [found again](#when-something-interrupts-drive-work),
  also after a reload, an edit or another choice of folder. If the Breakdown was edited since, the same document is brought
  up to date, unless others can see it by now. Failure to verify the returned ID and checksum keeps the local work.
- [Local removal](local-persistence.md) additionally checks the active grant,
  selected File, current in-memory revision and stored revision. Edits during
  the upload can leave a saved Drive revision and a newer Local Breakdown.
  The retained copy stays independent. Saving its changes creates a new
  Drive document. To update the first file, open it from the Drive list.
- **It can be edited during the save.** What it holds right before the document is sent is what is saved. Deleting it, or
  choosing or removing its Video, stops the save. So does a Video that was changed in Drive before the document was sent, unless the
  file is still here to send again. When it is done, its page becomes that of the Drive Breakdown.

### Create in Drive

**Create** beside the **Google Drive** heading opens the editor on a new Breakdown for the open folder, with its title
selected. **Nothing is created in Drive until there is something to save**: the file is created when the title is
[left](#the-title-and-the-filename) after a change, and is named by it. Owner decision, 24 December 2026
([#57](https://github.com/alexfeigin/dance-breakdown/issues/57), changing [#49](https://github.com/alexfeigin/dance-breakdown/issues/49)).
Code: [`driveCreate.ts`](../../src/lib/drive/driveCreate.ts). [Where the button shows](drive-workspace.md#create).

**Create Breakdown** on a tile in Videos does the same for that Video ([#53](https://github.com/alexfeigin/dance-breakdown/issues/53)).
The new Breakdown goes to the top of the Breakdowns folder and references the Video from its first write. Before the editor
opens, the Video is read again: it must still be a downloadable Video within the size limit. The Video's access is unchanged.

- **Create only reserves a file ID.** It gives the editor its address and the draft its key, and creates no file. Until
  Drive has the file, the page says **Not in Drive yet**, and Share and Save a copy wait.
- **What counts as input**: a title other than blank or the one it starts with, a description, song, tempo or Segment, or another
  Video than the one it began with. Input other than the title is [autosaved](#autosave-and-recovery) as usual, so a Segment added before the title
  creates “New Breakdown.breakdown”, which is renamed when the title is left. A Video chosen in the editor is in the first write.
- **Without input nothing is created or kept**, also after typing something and removing it again. A reload then goes to the library.
- **The only new document allowed in a shared folder.** If the folder, or one around it up to Breakdowns, is shared or
  someone else's, a notice names it before the editor opens, with **Create** and **Cancel**.
  A private folder shows no notice. [Private saves](#saving) keep refusing a shared folder.
- **The whole path is read again** right before the document is sent. A folder that was moved, is missing or
  can't take new files stops it. One that was shared since brings up the notice, once per folder. After **Cancel** the draft is kept, nothing is saved by itself, and **Retry save** or opening it again asks again.
- **The input is a [draft](#autosave-and-recovery) from the first change on**, with the reserved ID, the folder and the checksums of
  everything sent. After closing the tab, the library of that account lists it above the folders as **Not in Drive yet**, with **Open** and
  **Discard**. Discard doesn't take over from a tab that is editing it, because that tab would save it first. An expired sign-in or another account works as for any draft. Opened again, it is saved like any draft.
- **Once something was sent without an answer**, the page and the library say **Not confirmed in Drive** instead. Discard then looks for the file
  first and says whether it is in Drive, where it stays, or that it may still arrive. **Discard draft** in the editor then returns to the library,
  so nothing typed later can replace that file.
- **Going on in a second tab** waits for the first to hand over. If that created the file, the second opens it as an ordinary document.
- **A lost response never makes a second document.** Once something was sent, the next save looks at the reserved ID first:

| Found | Result |
| --- | --- |
| The document, as it was sent | It is this Breakdown. Anything typed since is saved to it. |
| The same, but shared since, without the user having agreed | The same, and the page says that others may see it. |
| Nothing (404) | It is sent with the same ID. |
| Changed by someone else since | [The user chooses](#two-versions), as for any conflict. |
| In trash | Nothing is written, and the draft stays. |
| No answer, or no checksum yet | Nothing is written. The next save looks again. |

- Once the file exists, a reload stays in the editor, as for [any Breakdown](#opening). A [new one on this browser](local-persistence.md#desired-behaviour) follows the same rule about input.

Known limits: a new Breakdown whose unconfirmed file was put in the trash can't be saved until it is restored in Drive. A folder that is
shared between the last check and the upload gets the document without a notice. A [message](messages.md) then says that others may see it.

Tests: [Create, save and reopen in Drive](../testing.md#create-save-and-reopen-in-drive).

### The title and the filename

**Leaving the title field is what saves a title** ([#57](https://github.com/alexfeigin/dance-breakdown/issues/57)). While it is typed,
nothing is sent to Drive by a timer, a poll or a reconnect. The draft in this browser has every change.

- **Left** means that another part of the page takes the focus, Enter, going to another mode or page, or another tab
  [taking over](#one-editing-tab). Switching to another window isn't leaving, although browsers report it as such.
- **The file is renamed by the same request that saves the title**, so there is no state with only one of them. How Drive treats a new
  name when that upload is cut off isn't documented. The next save sends the name again if it is still the old one.
- **Only a name that came from the title changes**: that of the last confirmed title, or “New Breakdown.breakdown”, also as
  “New breakdown.breakdown” from before [#24](https://github.com/alexfeigin/dance-breakdown/issues/24). A file renamed in Drive keeps
  its name. A blank title gives “Untitled.breakdown”.
- Tiles, Recent and menus show the new name at once.

### Destination folder

A Local Breakdown goes to the same path under Breakdowns as its [Local Folder](local-persistence.md#folders).
Code: [`driveFolders.ts`](../../src/lib/drive/driveFolders.ts), and the confirmation in
[`saveToDrive.ts`](../../src/composables/saveToDrive.ts).

**An existing folder is always reused.** Each part of the path is looked up in the folder found before it.
A folder with exactly that name comes first, then one that differs only in capitals or surrounding spaces.

| Found | Result |
| --- | --- |
| One | It is used. |
| None, in a complete listing | It is created, after the confirmation named it. |
| Several | The user picks one. Each is shown with some of its contents. |
| The listing failed or is incomplete | The save stops. Nothing is created and the browser copy stays. |
| One that is shared or someone else's | The save goes to Breakdowns, and the confirmation says why. The user can move it afterwards. |

- **Folders made by hand in Drive are invisible.** With `drive.file` the app sees only what it created or the user
  selected. Checked on live Drive on 24 December 2026: a folder made in Drive's own page, inside Breakdowns, was
  missing from the app's listing. After selecting it in Google Picker it was listed, and the app could create folders in it.
  Folders that the user made inside that one stay invisible until they are selected too. So when a folder
  would be created, the confirmation offers **Choose an existing folder**, which opens Picker there.
  The choice must be directly inside the folder found so far. Its name may differ.
- **Looked up again after the confirmation**, before a Video is sent and again before the document. If the
  confirmed folder was moved, trashed or shared, or the choice became ambiguous, the save stops.
- **Folders are created last**, after checking the document and that the folder they go in is private, one save at a time per account, across tabs. Each save looks again once it is its
  turn, so a retry, a lost response or a second save finds the folder made before. A request to create a folder isn't
  cancelled with the save. The lookup after it waits for the answer.
- A Breakdown at the top level needs no lookup.

Known limits: other browsers and devices can create the same folder at the same moment. So can two tabs without Web
Locks (Safari before 15.4). If the answer to a save was lost and the user then confirms another destination, the earlier
document counts and stays where it is. The message says that it is in another folder.

Tests: [Find and organise](../testing.md#find-and-organise), [Backup, and moving between browser and Drive](../testing.md#backup-and-moving-between-browser-and-drive).

## Autosave and recovery

In one browser, [one tab at a time edits](#one-editing-tab) a Drive Breakdown.
Other browsers and devices aren't coordinated. A detected conflict pauses autosave. The last successful save wins
when the user [chooses their version](#two-versions) or a concurrent update
lands between the final check and upload. There is no merge.

**Edits belong to the app, not to the page.** The states an edit can be in are in [`editState.ts`](../../src/lib/breakdown/editState.ts), the same as
[on this browser](local-persistence.md). [`driveSync.ts`](../../src/composables/driveSync.ts) saves one Breakdown, and
[`driveEdits.ts`](../../src/composables/driveEdits.ts) keeps it going after its page was left.

- An in-place edit, including a Cut, updates the timestamp and stores a draft
  in localStorage under the Drive permission ID and file ID. The draft contains
  the single-document export and the base Drive checksum when available.
  When typing continues during an unconfirmed upload, the newer draft also
  remembers the checksum of the sent JSON. A matching Drive read confirms
  that upload alone and resumes autosaving the remaining edits, even after
  reopening. A different remote change still requires a choice.
  The draft survives page closure, expiry, Disconnect
  and local reset. It is separate from the Pending Save and preview cache.
- After 700 ms without edits, when [the title is left](#the-title-and-the-filename), or immediately on **Save changes**, recheck
  access and send JSON only. **Saving** covers one revision at a time. Only
  explicit discard or confirmation by checksum or exact readback clears
  the current draft. Newer edits queue another save.
- **A save that fails is tried again** by itself, first after 2 s and then at longer intervals up to a minute, and at once when the browser is online or
  the user chooses **Retry save**. A [message](messages.md) says what went wrong, that the app keeps trying, and that until then the changes are only on this device.
  The status beside the title says **Only on this device** until Drive has them, also when the message is gone. So does the tile.
- Edits that are undone before the save aren't sent. This compares with the last confirmed version, and only while that is still what the draft is based on.
- **Leaving the page asks nothing.** The edits are still saved, and tried again, from wherever the user goes in the app. If only the user can settle it, such as after
  a refusal or with two versions, a message offers to open the Breakdown.
- **Coming back to unsaved work.** If the tab that wrote it is gone, the app asks: “You have some unsaved work on this device. Would you like to recover it or abandon it?”
  **Recover** shows and saves it. **Abandon** is the only answer that deletes it. **Not now** and closing the question change nothing: the page shows what is in Drive, says
  **Unsaved work on this device**, and asks again before editing. It isn't asked after a reload, a reconnect or a [handover](#one-editing-tab) from the tab that worked on it, because that work was never left. A tab that
  only had the question open hands over the question. If Drive changed too, the
  user [chooses between the versions](#two-versions) instead. A new Breakdown that has no file yet waits [in the library](#create-in-drive).
- Reopening requires a successful Drive read with the matching account before
  restoring and retrying a draft. A different account cannot see or retry it.
  Losing edit rights returns to View mode and keeps the draft. Losing read
  access hides the document. **An expiry changes nothing on screen.** The Breakdown can still be edited, the page says that changes are only on this device, and they are
  saved once the [connection is back](drive-session.md#renewing). What needs Drive waits, such as sharing, duplicating and deleting. Disconnect and another account hide the Breakdown.
  During a save or poll, a missing file or unclassified 403 (even an
  unreadable error body) also drops the preview and stops playback as a
  precaution. Reopen or retry after access is restored.
  A 401 ends the connection [like an expiry](drive-session.md#without-a-connection).
- A poll advances the draft base only when it confirms a sent revision. Before upload, check
  that checksum against fresh metadata. A changed checksum or a recovered
  draft without a verifiable base pauses automatic saves until the user [chooses](#two-versions). An external write between
  the last metadata check and upload can still race (unfiled).
- **Discard draft** asks before dropping unsaved edits, restores the last
  confirmed copy and refreshes it. Viewers can discard too. After a failed
  open, the matching account can discard without revealing the draft. That needs the lease,
  so a draft that another tab is editing can't be discarded from here. A storage error retains unsaved edits.
- Visible documents check Drive every three seconds and on return to the tab.
  Replace only clean models. Refreshes never count as edits. A changed Video
  restarts playback preparation. A changed recording, Segment order or Cut
  timeline ends an active Cut session because the undo history may be invalid.
- Unreadable drafts block editing. If browser storage refuses an edit, or can't be read for a moment, the status says **Only in this tab**, closing the tab warns, and it is still saved to Drive.
- **What isn't protected:** clearing the browser's data, or the browser making room, removes what isn't in Drive yet. Changes marked **Only in this tab** are lost with the tab. Manual repair of damaged drafts is unsupported (unfiled).

Tests: [Create, save and reopen in Drive](../testing.md#create-save-and-reopen-in-drive).

### Two versions

A Breakdown that was changed here and in Drive is never merged, replaced or made into two without an answer. The panel is the same
[as on this browser](local-persistence.md#two-versions): [`TwoVersions.vue`](../../src/components/TwoVersions.vue).

- It shows **Your version on this device** and **The version in Google Drive**, with the time of the last edit and what differs. **Keep this version** asks
  first, and says that the other one goes.
- Until then the Breakdown is in View mode, nothing is sent, and both versions are safe. Leaving the page or closing the tab changes nothing.
- Keeping the one from this device replaces the entire Drive document, including notes and the Video link, if Drive still has the version that was shown. If it changed again,
  the panel shows the new one. That needs edit rights. Keeping the one from Drive removes the draft.
- A draft that an earlier version was saving with Keep both opens like any other. The document that it may have created stays in Drive.

Tests: [Several tabs and conflicts](../testing.md#several-tabs-and-conflicts).

### One editing tab

Only the tab that holds the lease for an account and Drive file edits, saves or
reads its stored draft ([#43](https://github.com/alexfeigin/dance-breakdown/issues/43)).
Code: [`editLease.ts`](../../src/lib/drive/editLease.ts) (the lock and the messages
between tabs), [`driveEditing.ts`](../../src/composables/driveEditing.ts) (when a tab
takes and leaves it), [`driveDraft.ts`](../../src/lib/drive/driveDraft.ts) and
[`driveSync.ts`](../../src/composables/driveSync.ts).

- **Taking it.** Edit, Cut, changing the Video and deleting, also from
  [a tile and its menu](drive-workspace.md#tile-actions), take the lease, a Web
  Lock named by permission ID and file ID. Before input is enabled, the tab rereads
  Drive and the stored draft. If Drive can't be reached, it goes on from the last
  confirmed copy, and the check before each upload still applies.
- **View takes no lease** and follows Drive, with one exception: a tab that opens a
  Breakdown with a stored draft takes the lease if it is free, never by asking the other tab, to
  go on with the draft or ask the user about it. Other tabs show what is in Drive.
- **Keeping it.** The lease ends when the tab is in View or on another page with nothing unsaved, and
  when the tab closes. The [handout](#handout) keeps it for the editor underneath.
- **Handing over.** Asked by another tab, the editing tab stops input and has five
  seconds to finish its save or try once. Then it returns to View, withdraws an open
  confirmation that would change the Breakdown, and offers **Edit here**. Edits that weren't saved are in the stored draft, with their base,
  and the next tab continues them.
- **Refusing.** If the edits are neither saved nor stored, or a Video change or
  deletion is running, the tab keeps editing and both tabs say so.
- **No answer.** After 1.5 seconds of silence the lock is taken. A tab that answered
  is never overruled, however long it takes. Cancel or closing that tab ends the wait.
- **Waking up.** Right before content or a deletion is sent, the tab asks the browser whether it
  still holds the lock. Each lease has its own draft entry, with a new key for every
  version, so tabs can't change or delete each other's drafts, even during a takeover.
  What a tab typed after it lost the lease is kept as a separate draft.
- **Full storage.** Edits that browser storage refused stay in their tab, unsaved, and
  are stored again when it takes editing back. Storing a version or taking a draft over
  briefly needs room for a second copy. Without it, the earlier entry stays as it was.
  A tab that can't take a draft over says so and doesn't edit.
- **Several drafts** come up one at a time in View. One that doesn't continue the
  revision in Drive is a conflict and is never uploaded unasked. The editor's **Delete**
  stops while another draft waits and brings it up, as a tile stops for any draft.
- Without Web Locks, every tab can edit and they share one draft entry. An entry that
  another tab changed is not replaced, but that comparison is not atomic.

**Known limit.** A request that has already left can't be recalled, and Drive has no
conditional write. If the previous tab's upload lands after the next tab's newer save,
it replaces it. The next tab recognizes that upload while the Breakdown stays open and
connected there, on a refresh or when it starts editing again, and brings the newer
version back as a draft in conflict.

Tests: [Several tabs and conflicts](../testing.md#several-tabs-and-conflicts).

## When something interrupts Drive work

[#98](https://github.com/alexfeigin/dance-breakdown/issues/98). Code: [`driveOnce.ts`](../../src/lib/drive/driveOnce.ts) (creating a file once),
[`workStore.ts`](../../src/lib/drive/workStore.ts) (what is remembered), [`driveWork.ts`](../../src/composables/driveWork.ts) (doing it) and
[`unfinishedWork.ts`](../../src/composables/unfinishedWork.ts) (going on with it).

Saving to Drive, saving a copy there and uploading a Video belong to the app, not to the page that started them. **Moving to
another page doesn't stop them.** The message about them has a button that does.

| Work | Another page | Closed tab or reload | Lost connection or expiry |
| --- | --- | --- | --- |
| **Save to Google Drive** | goes on | goes on by itself | goes on by itself, after an expiry once the user reconnects |
| **Save a copy** to Drive | goes on | the same. Stops with a message if the source changed since | the same |
| **Upload Video** for a Drive Breakdown | goes on, and other tabs can't edit that Breakdown until it is done | the same. The Breakdown gets the Video if it still has the previous one and nobody is editing it. Otherwise a message says that it is in Videos | the same |
| **Upload Video** for one that isn't in Drive yet | goes on, and a message says that the Video is in Videos | the same | the same |
| **Save a copy** on this browser | goes on | ends, and nothing was saved | fails with a message, and nothing was saved |
| Edits and a new Breakdown | [goes on](#autosave-and-recovery) | a reload goes on. After closing the tab, the user is asked when the Breakdown is opened | goes on by itself, after an expiry once the connection is back |
| A move that has to keep or take back people's access | goes on | **not finished.** A message asks to check the folder and access in Drive | the message about the move says what isn't confirmed |
| Sharing, trash, restoring, renaming and other moves | one request each, or steps that the page shows | not repeated. Drive shows what was done | fails with a message |

- **Why a move isn't finished by itself:** who should have access can have changed since, and nothing may be shared unasked.
- **Only the same account goes on**, and only one tab, held by a Web Lock. When that tab closes, another open tab takes over, also one that was open before.
  Without Web Locks nothing goes on by itself, and a message says so.
- **Until it goes on, a message says** what isn't finished and what is safe, with **Reconnect** if that is what it waits for.
- **When Drive doesn't answer**, it is tried again after 30 s, 1 min and then every 5 min, and at once when the browser is online or the page is seen again.
  If this browser's storage doesn't answer, it waits 30 s between tries, and the message says so.
- **What the user stopped, or was told about, isn't tried again.** What it had created is remembered, so that the next try uses it.
- **What is remembered**, in this browser only: the account, the IDs reserved, checksums of what was sent, the destination or choice, and
  the title or file name for the messages. Never someone else's content. The video file is kept too, until it is in Drive
  or another one is chosen for the same Breakdown.
  Disconnect keeps all this, like unsaved drafts, for when the account returns. A reset removes it. It is forgotten after 30 days.
- **Nothing is made twice.** Each file and folder gets an ID from Drive, which is stored before anything is sent. The next try looks there first:

| Found | Result |
| --- | --- |
| What was sent, and nobody else can see it | It counts, wherever it is by now. |
| Changed or shared since | It is named and kept. Trying again makes a new one. |
| In trash | A new one is made. |
| Nothing | It is sent with the same ID. Drive refuses a second file with that. |
| No answer, or no checksum yet | Nothing is sent. |
| The browser can't read or store what was sent | Nothing is sent, and a message says so. |

A [new Breakdown](#create-in-drive) differs, because the user goes on working in that very file: one that was changed is a conflict, one in the trash stops
it, and it can be shared if the user agreed.

Known limits:
- An upload starts from its first byte again. If the browser has no room for the video file, or evicts it, a save stops
  after a reload and a message asks to open the Video again. The Breakdown is still there.
- A second try in another browser knows nothing of the first.
- A browser can suspend a page in the background, mostly on phones. The work then goes on when the page is back.
- Without a connection when the page loads, work waits for the user to reconnect.

Tests: [Backup, and moving between browser and Drive](../testing.md#backup-and-moving-between-browser-and-drive),
[Videos in Drive](../testing.md#videos-in-drive), [Save a copy](../testing.md#save-a-copy).

## Opening

**Each screen has its address, as on this browser:** `#/drive/<fileId>` with `/edit`, `/cut` or `/print`. Back returns to the
screen before, and a reload stays. The address without a screen is View mode, although on this browser it is the
editor, because this is the address that people share, also with **Share**. An address copied from the editor opens the editor for someone who may edit, and View mode for others. A [tile](drive-workspace.md#tile-actions) opens `/edit`.

The editor and Cut mode show only once Drive has confirmed the right to edit and this tab [has the lease](#one-editing-tab). Until
then the page is in View mode. If that is refused or ends, it stays there and the address follows. Addresses with `?edit=1`, from before the editor had its own, still open it.

What differs between a Breakdown in Drive and one on this browser is in [`DriveView.vue`](../../src/views/DriveView.vue) and
[`LocalView.vue`](../../src/views/LocalView.vue). The screens are the same ([#99](https://github.com/alexfeigin/dance-breakdown/issues/99)). The document
and Video each require their own metadata and download access. A
[cached preview](drive-workspace.md#drive-cards) of the user's own document is immediately
readable during the access check. The preview of a document someone else owns stays hidden
until Drive confirms access. That depends on the owner in the preview itself, so it holds
even if the shared list doesn't name the document. Save to Google Drive seeds this preview
with the confirmed document, including the uploaded Video’s Drive reference. This means a document trashed elsewhere can briefly
remain visible until Drive replies. Failed checks hide the snapshot on this page. After a transient
failure its [tile keeps the preview](drive-workspace.md#drive-cards). Editing
and Video download wait for confirmation. Matching SHA-256 skips the second
JSON download. Changed or unknown checksums require a fresh read. The editor
uses a separate copy so refreshes never replace unsaved edits. Requests
include the corresponding resource key when present. Invalid documents fail
before editing. Video failure leaves annotations usable with a retry action.
Playback uses a temporary object URL shared across View, editor and Cut mode.
Leaving the page or losing the grant releases it. Opening never saves the document. After
a confirmed open the app sets this account's last-viewed time in Drive, for
[Recent](drive-workspace.md#recent). That changes neither the content, its checksum nor
the modified time, and a failure is ignored.

## Handout

**Printable handout** in a tile's menu or the editor opens `#/drive/<fileId>/print`. It is a
screen of the same page as View mode and the editor, so it has the same access checks, account
rules, reconnect and refresh, and it returns after a reload.

- The way back leads to the screen it was opened from, and editing goes on there.
- It shows what is on screen, including unsaved edits, which keep saving. Going there and back
  asks nothing about leaving.
- Nothing shows until Drive confirms access, not even a remembered preview.
- It doesn't download the recording. That starts on the way back.
- Each image is made from one version. A later change makes new images on the next click.

## Video size limit

The [per-video limit](../../src/lib/video/videoSize.ts) is **250 MB** (250,000,000
bytes inclusive). Local selection, reselection and replacement check the file
before releasing the previous player. Drive uploads check before hashing or
uploading. The in-app Videos folder marks oversized files and disables
selection. Refresh the listing after replacing a recording in Drive.
The app rechecks live metadata before saving a selection from the folder
or Google Picker, including when the listed size was missing or stale.
Rejection preserves the previous Video and Cuts.

Opening a Breakdown or returning to the tab checks the linked Video's size
before playback. An oversized recording gets no media request or cache read.
Annotations remain usable. Readers and editors see **Open Video in Drive**
without retry or authorization prompts for a size refusal.
If the reported size is absent or stale, a transfer can start. The stream
stops before passing more than 250 MB to disk or the temporary Blob.
Streaming larger recordings is deferred to [#2](https://github.com/alexfeigin/dance-breakdown/issues/2).

Tests: [Videos in Drive](../testing.md#videos-in-drive).

## Reusing a Drive Video

Playback and [Save locally](#saving-a-copy) use [downloadVideo](../../src/lib/drive/driveVideo.ts). Each caller supplies a signal
and aborts it when finished with the Blob. Each request checks live metadata
and download permission before joining any transfer or reading storage. The
account permission ID, Video ID, SHA-256 and size must match. A rename or move
does not invalidate the recording. Missing checksum or size means a fresh
transfer on each new open. The last caller leaving cancels outstanding work.

Returning to a visible tab rechecks live access and releases playback on
failure. A different byte count or SHA-256 triggers a reload. If either
checksum is missing, a change in Drive head revision also triggers a reload
when both revision IDs are available. Otherwise the player keeps its current
URL and position. A same-size replacement without comparable checksums or
revision IDs can go undetected until the next open. Permission changes during
uninterrupted playback can go unnoticed until the next check.

[Video storage](../../src/lib/video/videoCache.ts) streams to the origin private
file system (OPFS). Only closed, size-checked and checksum-verified bytes
can be played from disk. Every disk read checks again, including after a
restart. Interrupted, corrupt and evicted entries can be downloaded again.
Web Locks serialize fills of the same revision and protect active files
across tabs. Eviction targets 512 MiB, oldest writes first. Concurrent writes
and active playback can temporarily exceed that target. **Drive account**
→ **Clear Video cache** and Disconnect attempt to clear unused recordings
across accounts. Files in use, including by a Local Breakdown saved from Drive,
or inaccessible can remain. Like other site
data these bytes are available to code on this origin and users with access
to the browser profile. An account switch alone leaves the cache on disk.

Without writable OPFS or Web Locks, the browser
buffers a temporary Blob. **Retry without caching** also uses that path
after a write failure. It can require substantial memory. **Open Video in
Drive** offers external preview during a download or playback failure.
Drive handles access and playback there. The external player has no app
Cut, loop or mirror controls. See the [measurements and device checks](../drive-video-checks.md).

Tests: [Videos in Drive](../testing.md#videos-in-drive).

## Duplicate

**Duplicate**, in the editor or a tile's menu, makes “… (copy)” at once in the same folder, as on this browser
([#99](https://github.com/alexfeigin/dance-breakdown/issues/99)). The editor then goes to it. Code:
[`createInDrive.ts`](../../src/composables/createInDrive.ts).

- **It has what the user sees**, with edits that Drive doesn't have yet. From a tile, those are the edits that opening the Breakdown
  would bring up. They stay with the original too, and no other tab loses editing. If they can't be read, nothing is made.
- **It references the same Video**, and nothing is asked about it: both are the user's own Breakdowns.
- **The same folder** is looked up from the file when it is duplicated. If that isn't in the library, the duplicate goes to the top of Breakdowns.
  If others can see the folder, the [notice for a new Breakdown](#create-in-drive) asks first.
- **It is a new Breakdown like any other**: a draft with a reserved ID until Drive has it. If that fails, it waits in the library like any [new Breakdown](#create-in-drive), and opening it saves it.
- **A Breakdown of someone else opens [Save a copy](#saving-a-copy) instead**, because its folder and Video belong to them. The user decides
  what to do about the Video, and unsaved edits have to be saved first.

Tests: [Find and organise](../testing.md#find-and-organise), [Create, save and reopen in Drive](../testing.md#create-save-and-reopen-in-drive).

## Saving a copy

**Save a copy** ([#9](https://github.com/alexfeigin/dance-breakdown/issues/9)) is
open to readers and editors of a saved revision. Code:
[`driveCopy.ts`](../../src/lib/drive/driveCopy.ts) and
[`localCopy.ts`](../../src/composables/localCopy.ts). The dialog reads the
document and its Video separately when it opens, and again right before writing.
A changed revision, size or owner stops the copy and shows the new state for
another decision. The source document, Video and permissions are never written.

| Choice | Needs from Drive | Result |
| --- | --- | --- |
| **Save a copy to my Drive** | copy and download on the document | A private document in Breakdowns, titled “… (copy)”. |
| · **Use the original Video** | download on the Video | The same Video Reference. The dialog warns that access can be lost. |
| · **Copy the Video too** | copy and download on the Video, a checksum and at most 250 MB | Drive duplicates the file into Videos. The dialog states the size and account first. |
| **Save locally** | download on the document | A Local Breakdown ([details](local-persistence.md)), in the [same folder](local-persistence.md#folders) if the user owns the original. |
| · **Download the Video** | download on the Video, at most 250 MB | Plays in this session and goes to the browser's downloads. |
| · **Save without the Video** | nothing | Notes and Cuts only, for either destination. |

- A copy has new Breakdown and Segment IDs. It carries no recipients. A Breakdown
  without a Video asks no Video question.
- A restricted choice stays visible with its reason. **Save without the Video** is
  never preselected. A failure or a changed source never switches to another
  choice. One that is no longer allowed is cleared for the user to decide.
- **Retries continue one copy.** There is one unfinished copy per account and source document, with its IDs and
  reserved files, until the document is confirmed. That covers failures, Cancel, closing the dialog, reconnecting and
  [a reload](#when-something-interrupts-drive-work). After confirmation, copying again makes a separate copy.
- **An unfinished copy is settled before any new write.** A document that did
  reach Drive counts as the finished copy, in whatever folder it is by now, only if it, its Video, the source and the
  choice are unchanged and nobody else can see it. Otherwise the save
  stops, names the document and says what changed. A copied Video that was
  edited or shared while its document is missing stops a retry of the same
  request too. It is kept, and saving again makes a new copy. Trashed files are
  replaced without asking. If Drive cannot answer, or has no checksum yet,
  nothing is written. Separate copies never share Breakdown or Segment IDs.
- A copied Video that was moved, or whose Videos folder was replaced, is used
  where it is. It is not moved back or duplicated, and the messages say it is in
  another folder.
- **Private means checked.** A created file that turns out to be shared, on the
  first try or a retry, stops the save. Saving again makes a new private file.
  [Private saves](#saving) check their document the same way. They still reuse a
  matching Video already in Videos, whoever can see it.
- **The same recording** means the same file ID, size and checksum, or the same
  Drive revision when there is no checksum. This is compared between the dialog
  and the confirmation, and for **Save locally** again after the download.
- An independent Video copy skips the checksum reuse that uploads have, because
  the match could be the original. If the document then fails, the message says
  where the Video copy is. Changing the choice leaves that file there.
- Cancel cannot stop a duplicate Drive has already started.

Tests: [Save a copy](../testing.md#save-a-copy).

## Changing Videos, deleting and retiming

Save any dirty edits first. Until then the Video button shows that they are unsaved or being saved, and says so when it is
used. It keeps its place, width and focus. **Add Video** or **Change Video**
opens the same dialog in both places. In Drive it has **Upload Video**, **Browse Drive** (Google Picker) and the Videos folder, and on this browser
**Open a Video from this device**. **Detach Video** leaves all Cuts
and annotations intact. On this browser it asks nothing, because no file is touched. In Drive, the rest of this section applies. Confirming saves this document immediately. Check edit
rights and the current revision before uploading and again before the document
write. Existing Videos stay in place. Failed changes retain the previous
reference on screen. Check Drive after a lost acknowledgement or an upload
followed by a failed document write. A private Video may remain for reuse.
An unavailable Video retains its reference with retry, Picker authorization
and **Request access** as the primary action. A Video failure alone
does not offer Reconnect.

**More → Clear all Cuts** in either editor asks before clearing start times.
Cut mode retimes the existing Segments in order, including undo and skip.
Drive autosaves the new times. Local persistence works as before.

**More → Delete Breakdown** saves unsaved edits first, for up to 5 s, so that Undo brings them back. If Drive doesn't get them, or both versions wait for
a decision, nothing is deleted and a message says why. That, or **Delete** in the tile's menu, moves only that document to the [Trash](trash.md), after
a revision check and live edit and trash checks. Its Video stays in Videos. After a confirmed
replacement or detachment, check the old Video's ownership, trash capability,
Video type, size and checksum. Read every visible workspace folder and known
document, including external selections. Incomplete or failed reads stop cleanup.
A remaining reference suppresses the prompt. **Keep Video** is the default.
**Move to trash** repeats the search and checks Video identity, revision and
rights. Report failures separately from the completed edit.

Drive visibility is partial. Hidden or external references and concurrent writes
after the final check can still be affected (unfiled). Exported Breakdown files
and Local Breakdowns imported from them are never scanned. An export can be
imported on any device, so scanning only this browser's storage would suggest
certainty the app cannot have. The prompt names exported files instead. Verify with disposable
files before relying on cleanup. The scan cost grows with workspace size.

Tests: [Videos in Drive](../testing.md#videos-in-drive).

## Limits and checks

- One PUT per upload with full-buffer hashing. In-app playback waits for
  the complete recording. Physical phone measurements remain open in
  [#7](https://github.com/alexfeigin/dance-breakdown/issues/7).
- Automatic checksum reuse searches direct children of Videos. Select nested
  Videos explicitly. On a shared Breakdown, attaching a different Drive Video
  opens [sharing](drive-sharing.md) after saving. Only an explicit action
  grants access to the replacement.
  A concurrent external permission change after a folder check remains possible
  (unfiled). Verify effective access in Drive after a concurrent change.

Tests: [Create, save and reopen in Drive](../testing.md#create-save-and-reopen-in-drive), [Videos in Drive](../testing.md#videos-in-drive).
For live checks use disposable files and [Drive setup](../drive-setup.md).
