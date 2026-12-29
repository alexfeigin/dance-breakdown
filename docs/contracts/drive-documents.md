# Drive Breakdowns

How a Breakdown is created, saved, opened, edited and copied in Drive.

## Format and identity

The Drive file ID identifies a document. The file is JSON, named by its [title](#the-title-and-the-filename) with
`.breakdown`, in the format of a single export with `schemaVersion: 2` (`documentFile` in [`driveDocuments.ts`](../../src/lib/drive/driveDocuments.ts)).

- **It reads back exactly**, with its IDs, order, Cuts and notes. Unchanged content gives the same bytes, so a checksum
  tells whether Drive has it. A local import differs: it makes new IDs and drops Drive links.
- **`schemaVersion` is 2.** One with 1 is read, and [upgraded](#upgrading-an-earlier-format) when somebody who may edit it opens it. One from a later version of the app is refused, with a message to update the app, and a damaged one too. Both stay as they are
  ([ADR 0004](../adr/0004-give-stored-data-explicit-versions.md)).
- **The Video** is `null` or `{ "kind": "drive", "id": "…", "resourceKey": "…" }`, without the key if there is none.
- No Video bytes, access rights or recipients are in it.

## Saving

**Save to Google Drive** moves a Local Breakdown to Drive, after a question that names the account and the folder.

- **It is meant to be private.** The app shares nothing itself. Right before each upload, the target folder must be the user's own and private.
  Otherwise nothing is sent.
- **If the folder is shared between that check and the upload**, others may already see the new file. The app notices only afterwards: the save stops, names the file,
  leaves it in Drive and keeps the browser copy. It can't prevent this ([#116](https://github.com/alexfeigin/dance-breakdown/issues/116)).
- **Nothing is trashed**, and the source file isn't changed.
- **A Video that isn't open** has to be opened again first. The save never leaves it out by itself. If Videos already has the same
  recording, by checksum and not in a folder inside it, that one is used, whoever can see it.
- **A retry never makes a second file.** What an earlier try sent is [found again](#when-something-interrupts-drive-work),
  also after a reload, an edit or another choice of folder. If the Breakdown was edited since, the same document is brought
  up to date, unless others can see it by now.
- **It can be edited during the save.** What it holds right before the document is sent is what is saved. Deleting it, or
  choosing or removing its Video, stops the save. So does a Video that was changed in Drive before the document was sent, unless the
  file is still here to send again.
- **The browser copy is removed last**, in one transaction, once Drive has confirmed the document's ID and checksum, and only if the copy, its
  Video and the account are still the same and there is no [Pending Save](local-persistence.md#desired-behaviour). Otherwise, also if the transaction fails, it stays, independent of the Drive one, and saving it again makes a new
  document. When it is removed while on screen, its page becomes that of the Drive Breakdown.
- **Cancel** stops the save without disconnecting the account.

### Create in Drive

**Create** beside the **Google Drive** heading opens the editor on a new Breakdown for the open folder, with its title
selected. **Nothing is created in Drive until there is something to save** (owner decision): the file is created when the title is
[left](#the-title-and-the-filename) after a change, and is named by it.
Code: [`driveCreate.ts`](../../src/lib/drive/driveCreate.ts). [Where the button shows](drive-workspace.md#create).

**Create Breakdown** on a tile in Videos does the same for that Video. The new Breakdown goes to the top of the Breakdowns folder and
references the Video from its first write. Before the editor opens, the Video is read again: it must still be downloadable and within the
size limit. Its access is unchanged.

- **Create only reserves a file ID.** It gives the editor its address and the draft its key. Until
  Drive has the file, the page says **Not in Drive yet**, and Share and Save a copy wait.
- **What counts as input**: a title other than blank or the one it starts with, a description, song, tempo or Segment, or another
  Video than the one it began with. Input other than the title is [autosaved](#autosave-and-recovery) as usual, so a Segment added before the title
  creates “New Breakdown.breakdown”, which is renamed when the title is left.
- **Without input nothing is created or kept**, also after typing something and removing it again. A reload then goes to the library.
- **It is the only new document allowed in a shared folder.** If the folder, or one around it up to Breakdowns, is shared or
  someone else's, a notice names it before the editor opens, with **Create** and **Cancel**.
- **The whole path is read again** right before the document is sent. A folder that was moved, is missing or
  can't take new files stops it. One that was shared since brings up the notice, once per folder. After **Cancel** the draft is kept, nothing is
  saved by itself, and **Retry save** or opening it again asks again. If the folder is shared even later, a [message](messages.md) says that others may see the document.
- **The input is a [draft](#autosave-and-recovery) from the first change on.** After closing the tab, the library of that account lists it above
  the folders as **Not in Drive yet**, with **Open** and **Discard**. Discard doesn't take over from a tab that is editing it, because that tab would save it first.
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
| In trash | Nothing is written, and the draft stays until the file is restored in Drive. |
| No answer, or no checksum yet | Nothing is written. The next save looks again. |

Tests: [Create, save and reopen in Drive](../testing.md#create-save-and-reopen-in-drive).

### The title and the filename

**Leaving the title field is what saves a title.** While it is typed, nothing is sent to Drive by a timer, a poll or a reconnect. The
draft in this browser has every change.

- **Left** means that another part of the page takes the focus, Enter, going to another mode or page, or another tab
  [taking over](#one-editing-tab). Switching to another window isn't leaving, although browsers report it as such.
- **The file is renamed by the same request that saves the title.** If Drive still has the old name after a request that was cut off, the
  next save sends the name again.
- **Only a name that came from the title changes**: that of the last confirmed title, or “New Breakdown.breakdown” in any capitals. A
  file renamed in Drive keeps its name. A blank title gives “Untitled.breakdown”.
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

- **Folders made by hand in Drive are [invisible to the app](../drive-probe.md#what-the-app-can-see)** until the user selects them in Google Picker. So when a folder
  would be created, the confirmation offers **Choose an existing folder**, which opens Picker there.
  The choice must be directly inside the folder found so far. Its name may differ.
- **Looked up again after the confirmation**, before a Video is sent and again before the document. If the
  confirmed folder was moved, trashed or shared, or the choice became ambiguous, the save stops.
- **Folders are created last**, one save at a time per account, across tabs. Each save looks again once it is its
  turn. A request to create a folder isn't cancelled with the save. The lookup after it waits for the answer.
- **An earlier try whose answer was lost counts where it is**, also if the user confirms another destination now. The message says that it is in another folder.
- Other browsers and devices can create the same folder at the same moment. So can two tabs without Web Locks.

Tests: [Find and organise](../testing.md#find-and-organise), [Backup, and moving between browser and Drive](../testing.md#backup-and-moving-between-browser-and-drive).

## Autosave and recovery

**Edits belong to the app, not to the page.** The states an edit can be in are in [`editState.ts`](../../src/lib/breakdown/editState.ts), the same as
[on this browser](local-persistence.md). [`driveSync.ts`](../../src/composables/driveSync.ts) saves one Breakdown, and
[`driveEdits.ts`](../../src/composables/driveEdits.ts) keeps it going after its page was left, over a new connection too ([`driveOpening.ts`](../../src/composables/driveOpening.ts)). In one browser, [one tab at a time edits](#one-editing-tab).
Other browsers and devices aren't coordinated, and nothing is ever merged.

- **Every edit, also a Cut, goes into a draft in this browser first.** It belongs to the account and the file, and knows which revision in
  Drive it is based on and everything that was sent without an answer. It has a version of its own, `draftVersion`, beside the document's. It survives closing the page, an expiry, Disconnect and a reset.
- **It is saved** shortly after the last edit, when [the title is left](#the-title-and-the-filename), or at once with **Save changes**, one revision at a time. Before each upload the app
  checks the rights and that Drive still has the revision that the draft is based on. If not, [`draftStanding.ts`](../../src/lib/drive/draftStanding.ts) decides what the revision there means, the same as when the
  app opens or refreshes the Breakdown: it has these edits already, it is what the app had sent, or the user [chooses](#two-versions). A change in Drive between that check and the upload
  goes unnoticed ([#116](https://github.com/alexfeigin/dance-breakdown/issues/116)).
- **The draft goes only** when Drive confirmed exactly its content, or the user discards it. If an answer was lost, a later read that finds what was sent
  confirms that upload, and the newer edits are saved after it.
- **A save that fails is tried again** by itself, first after 2 s and then at longer intervals up to a minute, and at once when the browser is online or
  the user chooses **Retry save**. A [message](messages.md) says what went wrong, that the app keeps trying, and that until then the changes are only on this device.
  The status beside the title says **Only on this device** until Drive has them, also when the message is gone. So does the tile.
- Edits that are undone before the save aren't sent, if the draft is still based on the last confirmed version.
- **Leaving the page asks nothing.** The edits are still saved, and tried again, from wherever the user goes in the app. If only the user can settle it, such as after
  a refusal or with two versions, a message offers to open the Breakdown.
- **Coming back to unsaved work.** If the tab that wrote it is gone, the app asks: “You have some unsaved work on this device. Would you like to recover it or abandon it?”
  **Recover** shows and saves it. **Abandon** is the only answer that deletes it. **Not now** and closing the question change nothing: the page shows what is in Drive, says
  **Unsaved work on this device**, and asks again before editing. It isn't asked after a reload, a reconnect or a [handover](#one-editing-tab) from the tab that worked on it, because that work was never left. A tab that
  only had the question open hands over the question. If Drive changed too, the
  user [chooses between the versions](#two-versions) instead. A new Breakdown that has no file yet waits [in the library](#create-in-drive).
- **Discard draft** asks first, then shows the last confirmed copy and refreshes it. Viewers can discard too. After a failed
  open, the matching account can discard without seeing the draft, unless another tab is editing it.
- **Open documents follow Drive** every three seconds and when the tab is visible again. Only a Breakdown without unsaved edits is replaced, and that never counts as an edit. A changed Video
  is loaded again. A changed Video, Segment order or Cut ends an open Cut session, because its undo history no longer fits.

**When access changes:**

| What happened | Result |
| --- | --- |
| The connection expired | **Nothing on screen changes.** The Breakdown can still be edited, the page says that changes are only on this device, and they are saved once the [connection is back](drive-session.md#renewing). Sharing, duplicating and deleting wait. |
| Disconnect, or another account | The Breakdown is hidden. Another account can't see or save the draft. |
| No edit rights any more | View mode. The draft stays, and is saved if the rights return. |
| The file is missing, or Drive denies access, also without a clear reason | The Breakdown and its preview are hidden and the Video stops. The draft stays until the Breakdown can be read again. |

**When browser storage fails:** if it refuses an edit, or can't be read for a moment, the status says **Only in this tab**, closing the tab warns, and the edit is still saved to Drive.
A damaged draft blocks editing ([#117](https://github.com/alexfeigin/dance-breakdown/issues/117)).

**What isn't protected:** clearing the browser's data, or the browser making room, removes what isn't in Drive yet. Changes marked **Only in this tab** are lost with the tab.

Tests: [Create, save and reopen in Drive](../testing.md#create-save-and-reopen-in-drive).

### Two versions

A Breakdown that was changed here and in Drive is never merged, replaced or made into two without an answer. The panel is the same
[as on this browser](local-persistence.md#two-versions): [`TwoVersions.vue`](../../src/components/TwoVersions.vue).

- It shows **Your version on this device** and **The version in Google Drive**, with the time of the last edit and what differs. **Keep this version** asks
  first, and says that the other one goes.
- Until then the Breakdown is in View mode, nothing is sent, and both versions are safe. Leaving the page or closing the tab changes nothing.
- **If Drive has the version again that the edits are based on**, there is nothing to choose. The panel and its question go, and the edits are saved.
- Keeping the one from this device replaces the entire Drive document, including notes and the Video link, if Drive still has the version that was shown. If either version
  changed since, the choice does nothing and the panel shows the new one. That needs edit rights.
- Keeping the one from Drive removes the draft, but only after the app read Drive again and found the version that was shown. If there is a newer one, the panel shows that.
  If Drive doesn't answer, nothing is discarded and a message says so.

Tests: [Several tabs and conflicts](../testing.md#several-tabs-and-conflicts).

### One editing tab

Only the tab that holds the lease for an account and Drive file edits it, saves it or takes over its stored draft. Reading a draft needs no lease:
[Duplicate](#duplicate) copies the edits in it, the library lists [new Breakdowns](#create-in-drive) by the title in theirs, and a page says that edits are waiting.
Code: [`editLease.ts`](../../src/lib/drive/editLease.ts) (the lock and the messages
between tabs), [`driveEditing.ts`](../../src/composables/driveEditing.ts) (when a tab
takes and leaves it), [`driveDraft.ts`](../../src/lib/drive/driveDraft.ts) and
[`driveSync.ts`](../../src/composables/driveSync.ts).

- **Taking it.** Edit, Cut, changing the Video and deleting, also from
  [a tile and its menu](drive-workspace.md#tile-actions), take the lease, a Web
  Lock named by permission ID and file ID. Before input is enabled, the tab rereads
  Drive and the stored draft. If Drive can't be reached, it goes on from the last
  confirmed copy, and the check before each upload still applies.
- **View takes no lease** and follows Drive, with two exceptions. A tab that opens a
  Breakdown takes the lease if it is free, never by asking the other tab, if there is a stored draft, to
  go on with it or ask the user about it, and if the document has to be [upgraded](#upgrading-an-earlier-format). Other tabs show what is in Drive.
- **Keeping it.** The lease ends when the tab is in View or on another page with nothing unsaved, and
  when the tab closes. The [handout](#handout) keeps it for the editor underneath.
- **Handing over.** Asked by another tab, the editing tab stops input and has five
  seconds to finish its save or try once. Then it returns to View, withdraws an open
  confirmation that would change the Breakdown, and offers **Edit here**. Edits that weren't saved are in the stored draft,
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
- **A request that has already left can't be recalled.** If the previous tab's upload lands after the next tab's newer save,
  it replaces it. The next tab recognizes that upload while the Breakdown stays open and
  connected there, on a refresh or when it starts editing again, and brings the newer
  version back as a draft in conflict. The same goes for a version from elsewhere that [waited for the user's choice](#two-versions):
  the edits here are saved, and then the user chooses between them and that version. Every upload without an answer counts, also an upgrade, however many there are,
  while the Breakdown stays open and connected in that tab, and as long as there is a draft. After that, or once the edits are discarded, one that still arrives looks like a change from elsewhere.
- **Without Web Locks** (Safari before 15.4), every tab can edit and they share one draft entry. An entry that
  another tab changed is not replaced, but that comparison is not atomic.

Tests: [Several tabs and conflicts](../testing.md#several-tabs-and-conflicts).

## When something interrupts Drive work

Code: [`driveOnce.ts`](../../src/lib/drive/driveOnce.ts) (creating a file once),
[`workState.ts`](../../src/lib/drive/workState.ts) (the states of a record, and what leads from one to the next),
[`workStore.ts`](../../src/lib/drive/workStore.ts) (keeping it in this browser), [`driveWork.ts`](../../src/composables/driveWork.ts) (doing it, and which event follows from how it ends) and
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

- **Why a move isn't finished by itself:** who should have access can have changed since, and nothing may be shared unasked. One tab says so, once for each move that was cut off, also a move that
  was still going on at Disconnect or a change of the account. That is told when the account is back. If this browser couldn't store that the move began, it goes on, and nothing is said after a closed tab.
- **Only the same account goes on**, and only one tab, held by a Web Lock. When that tab closes, another open tab takes over, also one that was open before.
  If several try at the same moment, the others look again after 30 s.
  Without Web Locks nothing goes on by itself, and a message says so.
- **Until it goes on, a message says** what isn't finished and what is safe, with **Reconnect** if that is what it waits for, also when the page loads without a connection.
- **When Drive doesn't answer**, it is tried again after 30 s, 1 min and then every 5 min, and at once when the browser is online or the page is seen again.
  If this browser's storage doesn't answer, it waits 30 s between tries, and the message says so.
- **What the user stopped, or was told about, isn't tried again.** What it had created is remembered, so that the next try uses it. If that can't be used, it is
  forgotten only after the stop is stored, so a tab that closes in between never leads to a second file by itself. The user can then be told about the old one twice.
- **Messages promise only what is known.** After something may have been sent, they don't say that nothing changed or was saved.
- **A late answer changes nothing.** Every try has its own time. One that was stopped, replaced or reset can't send, store or remove anything for the next one.
- **When this browser's storage fails:**

  | What fails | Result |
  | --- | --- |
  | Reading or storing what was done, when the user asks | Nothing is sent, and a message says so. What an earlier try left stays remembered. |
  | The same, while the app goes on | It waits and tries again. It isn't stopped. |
  | The database, when the user stops something | A note in `localStorage` says that it is stopped. While that can't be read, nothing goes on. |
  | Both, when the user stops something | A message says so. This tab keeps other tabs away and tries again until it is stored. If it closes before, the work can go on. Asking for the same again replaces the stop only once the new try is stored. |
- **Records have a version** ([ADR 0004](../adr/0004-give-stored-data-explicit-versions.md)). What earlier versions of the app stored is upgraded in place, and work that was stopped stays stopped. One that is damaged or
  from a later version is never replaced or removed, not even by a reset, and nothing is sent for it. While there is one, no kept video file is cleaned up.
- **What is remembered**, in this browser only: the account, the IDs reserved, checksums of what was sent, the destination or choice, and
  the title or file name for the messages. Never someone else's content. The video file is kept too, until it is in Drive
  or another one is chosen for the same Breakdown.
  Disconnect keeps all this, like unsaved drafts, for when the account returns. A reset removes what the app can read. It is forgotten after 30 days.
- **A retry looks for what an earlier try made.** Each file and folder gets an ID from Drive, which is stored before anything is sent. In this browser, the next try finds it by that.

For a file, it looks before sending anything:

| Found | Result |
| --- | --- |
| What was sent, also if it was only [upgraded](#upgrading-an-earlier-format) since, and nobody else can see it | It counts, wherever it is by now. |
| Changed or shared since | It is named and kept. Trying again makes a new one. |
| In trash | A new one is made. |
| Nothing | It is sent with the same ID. Drive refuses a second file with that. |
| No answer, or no checksum yet | Nothing is sent. |
| The browser can't read or store what was sent | Nothing is sent, and a message says so. |

A [new Breakdown](#create-in-drive) differs, because the user goes on working in that very file: one that was changed is a conflict, one in the trash stops
it, and it can be shared if the user agreed.

A folder has no content to compare. The next try asks Drive for it again with the same ID. If Drive already has it, it counts only while it is in the folder where it was
made, whatever its name is now or whoever can see it. If it was moved, trashed or deleted since, another one is made.

An upload starts from its first byte again. If the browser has no room for the video file, or evicts it, a save stops
after a reload and a message asks to open the Video again. The Breakdown is still there. A browser can also suspend a page in the background, mostly on phones. The work then goes on when the page is back.

Tests: [Backup, and moving between browser and Drive](../testing.md#backup-and-moving-between-browser-and-drive),
[Videos in Drive](../testing.md#videos-in-drive), [Save a copy](../testing.md#save-a-copy).

## Opening

**Each screen has its address, as on this browser:** `#/drive/<fileId>` with `/edit`, `/cut` or `/print`. Back returns to the
screen before, and a reload stays. The address without a screen is View mode, although on this browser it is the
editor, because this is the address that people share, also with **Share**. An address copied from the editor opens the editor for someone who may edit, and View mode for others. A [tile](drive-workspace.md#tile-actions) opens `/edit`.
Old addresses with `?edit=1` still open the editor.

Code: [`driveOpening.ts`](../../src/composables/driveOpening.ts) decides whether a preview may show, which resource key is used, and whether a connection
that is back goes on with the Breakdown or opens it again.

- **The editor and Cut mode show only once Drive has confirmed the right to edit** and this tab [has the lease](#one-editing-tab). Until
  then the page is in View mode. If that is refused or ends, it stays there and the address follows.
- **The user's own Breakdown shows at once** if this browser has a [preview](drive-workspace.md#drive-cards) of it, while Drive checks access. One that was
  trashed elsewhere can therefore be seen until Drive replies. Editing and the Video wait for Drive. If access is refused, the page hides it.
- **Someone else's stays hidden** until Drive confirms access. The preview itself says who owns it, so this holds even if the shared list doesn't name it.
- **The Breakdown and its Video have separate access.** Without the Video, the notes stay usable, with ways to get it back.
- **An unchanged document isn't downloaded again**, by checksum. What is downloaded must have the checksum that Drive names. Otherwise it is read once more, and then refused for now. A damaged one is refused.
- **The Video keeps its place** between View mode, the editor and Cut mode, and goes on playing after an expiry. Leaving the page, Disconnect and another account end it.
- **Opening saves the document only to [upgrade](#upgrading-an-earlier-format) it.** Otherwise it only sets this account's last-viewed time in Drive, for [Recent](drive-workspace.md#recent).

### Upgrading an earlier format

A document of an earlier format is written again in the current one when somebody who may edit it opens the Breakdown, from any screen or link, and before anything
of it can be edited. `upgrade` in [`driveSync.ts`](../../src/composables/driveSync.ts) does it.

- **It isn't an edit.** Everything in the Breakdown stays, also the time of its last edit. So do the file, its name, its folder and who can see it.
- **Listing, previews and copying only read.** So does somebody who may only view. The Breakdown shows as usual, and the document waits for someone who may edit it.
- **Nothing in it is lost.** For a document that the app wrote, only the number of the format changes. For any other, the layout of the file and the time of its export can change too. If it holds anything that writing it again
  would remove, such as the Move Library of a backup, opening it changes nothing. Adding something like that is an edit, so a draft or an upload from before it doesn't go on by itself. No copy of the earlier bytes is kept.
- **It is written under the same rules as an edit**: with the [lease](#one-editing-tab), if that is free, and only if this account may still edit it and Drive still has the version that was read.
  If another tab is editing, that tab's next save does it.
- **It is tried once each time the Breakdown is opened** or editing starts, for up to 10 seconds. Without an answer, or after a refusal, the app reads the document again. That decides whether it was upgraded.
  Nothing is sent again. The Breakdown opens either way, and its next save has the current format too.
- **A new checksum isn't a new version.** The app knows the checksum that the same content has in the earlier format, so [drafts](#autosave-and-recovery), uploads without an answer and
  [unfinished work](#when-something-interrupts-drive-work) go on from the upgraded document. Any other difference is somebody's edit, and the user [chooses](#two-versions).
- **A document whose bytes the app didn't write itself**, such as an export that somebody put into Drive, isn't upgraded while a draft waits, because the draft couldn't be told from
  one of another version afterwards. The draft's own save upgrades it.
- **An edit from elsewhere between the last check and the upload is lost**, as with any save. An earlier version of the app that was already sending can also put its format back, and the
  next opening upgrades that. An upgrade without an answer can also land later. The tab that sent it then [brings newer edits back](#one-editing-tab), and another tab can't tell it from a change from elsewhere ([#116](https://github.com/alexfeigin/dance-breakdown/issues/116)).

**Which documents still wait, and why:** [`scripts/stored-versions.js`](../../scripts/stored-versions.js) counts, under `Drive document`, what this browser last saw of each: `version 2`, `not read`, or
`earlier version` with `notOpened` (only listed or read so far), `readOnly`, `otherTab`, `draft`, `moreContent` (it holds something that writing it again would remove) or `failed` (Drive refused it, didn't answer, or had another version by then). `the one on this page` says it for the Breakdown that is open. Disconnect clears this.
A document that is damaged or from a later version counts as `not read`, and opening it says which.

Tests: [Create, save and reopen in Drive](../testing.md#create-save-and-reopen-in-drive), [Share, and open a shared Breakdown](../testing.md#share-and-open-a-shared-breakdown).

The screens are the same as on this browser. What differs is in [`DriveView.vue`](../../src/views/DriveView.vue) and
[`LocalView.vue`](../../src/views/LocalView.vue).

## Handout

**Printable handout** in a tile's menu or the editor opens `#/drive/<fileId>/print`. It is a
screen of the same page as View mode and the editor, with the same access checks, reconnect and refresh.

- The way back leads to the screen it was opened from, and editing goes on there.
- It shows what is on screen, including unsaved edits, which keep saving.
- Nothing shows until Drive confirms access, not even a remembered preview.
- It doesn't download the recording. That starts on the way back.
- Each image is made from one version. A later change makes new images on the next click.

## Video size limit

A Video can have up to **250 MB** (250,000,000 bytes), on this browser and in Drive. The limit is in
[`videoSize.ts`](../../src/lib/video/videoSize.ts).

- **It is checked before anything is given up**: before a chosen file replaces the player, before a file is hashed or uploaded, and
  again on Drive's live answer before a Video is attached. The Videos folder marks files that are too large. A refusal keeps the previous Video and the Cuts.
- **A linked Video that is too large** isn't downloaded or read from the cache. The notes stay usable, and **Open Video in Drive** is offered without a retry.
- **If Drive's size is missing or outdated**, the download stops before it passes the limit.

Tests: [Videos in Drive](../testing.md#videos-in-drive).

## Reusing a Drive Video

Playback and [Save locally](#saving-a-copy) share one download ([`driveVideo.ts`](../../src/lib/drive/driveVideo.ts)), and the browser keeps
what it downloaded ([`videoCache.ts`](../../src/lib/video/videoCache.ts)).

- **Every use asks Drive first** whether this account may download the Video, before it joins a running download or reads the cache.
- **The same recording** means the same account, file, checksum and size. A new name or folder doesn't matter. Without a checksum or size it is downloaded each time it is opened.
- **Only complete bytes with the right checksum are played**, checked on every read. Interrupted, damaged and evicted ones are downloaded again. A download that nobody waits for any more is cancelled.
- **Back on a visible tab**, the app asks Drive again. Lost access stops the Video, and a changed recording is loaded again. Otherwise it keeps its place. While it plays
  without interruption, a change of access isn't noticed, nor is a replacement of the same size when Drive gives no checksum or revision.
- **The cache** is in the origin private file system, for every account, and aims for 512 MiB by removing the oldest. Files that some tab is using stay, so it can be larger.
  **Clear Video cache** in the account menu and Disconnect remove what isn't in use, including by a Local Breakdown. Switching accounts removes nothing. Anyone with access to
  the browser profile can read it.
- **Without that file system or Web Locks**, and with **Retry without caching**, the Video is held in memory, which can take a lot.
- **Open Video in Drive** is offered during a download and after a failure. Drive's player has no Cuts, loop or mirror.

[Measurements and device checks](../drive-video-checks.md). Tests: [Videos in Drive](../testing.md#videos-in-drive).

## Duplicate

**Duplicate**, in the editor or a tile's menu, makes “… (copy)” at once in the same folder, as on this browser.
The editor then goes to it. Code: [`createInDrive.ts`](../../src/composables/createInDrive.ts).

- **It has what the user sees**, with edits that Drive doesn't have yet. From a tile, those are the edits that opening the Breakdown
  would bring up. They stay with the original too, and no other tab loses editing. If they can't be read, nothing is made.
- **It references the same Video**, and nothing is asked about it: both are the user's own Breakdowns.
- **The same folder** is looked up from the file when it is duplicated. If that isn't in the library, the duplicate goes to the top of Breakdowns.
  If others can see the folder, the [notice for a new Breakdown](#create-in-drive) asks first.
- **It is a [new Breakdown](#create-in-drive) like any other**: a draft with a reserved ID until Drive has it. If that fails, it waits in the library, and opening it saves it.
- **A Breakdown of someone else opens [Save a copy](#saving-a-copy) instead**, because its folder and Video belong to them. The user decides
  what to do about the Video, and unsaved edits have to be saved first.

Tests: [Find and organise](../testing.md#find-and-organise), [Create, save and reopen in Drive](../testing.md#create-save-and-reopen-in-drive).

## Saving a copy

**Save a copy** is open to readers and editors of a saved revision. Code:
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
| **Save locally** | download on the document | A Local Breakdown ([details](local-persistence.md#desired-behaviour)), in the [same folder](local-persistence.md#folders) if the user owns the original. |
| · **Download the Video** | download on the Video, at most 250 MB | Plays in this session and goes to the browser's downloads. |
| · **Save without the Video** | nothing | Notes and Cuts only, for either destination. |

- A copy has new Breakdown and Segment IDs and no recipients. A Breakdown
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
  nothing is written.
- A copied Video that was moved, or whose Videos folder was replaced, is used
  where it is, and the messages say it is in another folder.
- **Private means checked**, as for [any save](#saving). A created file that turns out to be shared, on the
  first try or a retry, stops the save. Others may already see it, and it stays in Drive. Saving again makes a new file.
- **The same recording** means the same file ID, size and checksum, or the same
  Drive revision when there is no checksum. This is compared between the dialog
  and the confirmation, and for **Save locally** again after the download.
- An independent Video copy skips the checksum reuse that uploads have, because
  the match could be the original. If the document then fails, the message says
  where the Video copy is. Changing the choice leaves that file there.
- Cancel cannot stop a duplicate that Drive has already started.

Tests: [Save a copy](../testing.md#save-a-copy).

## Changing Videos, deleting and retiming

**Add Video** or **Change Video** opens the same dialog in both places. In Drive it has **Upload Video**, **Browse Drive** (Google Picker) and the Videos folder, and on this browser
**Open a Video from this device**. **Detach Video** leaves all Cuts and notes. On this browser it asks nothing, because no file is touched.

In Drive:

- **Unsaved edits are saved first.** Until then the Video button says that they are unsaved or being saved. It keeps its place, width and focus.
- **The change asks first and is saved at once**, after checking the right to edit and the revision, both before an upload and before the document is written. If it fails, the previous Video stays.
  An uploaded file may remain in Videos, where the next try finds it. If an answer was lost, a message asks to check Drive.
- **In a shared Breakdown**, another Video opens [sharing](drive-sharing.md) afterwards. Only the user's action there gives anyone access to it.
- **A Video that can't be opened** stays linked, with a retry, approval in Picker and **Request access** first. That alone doesn't offer **Reconnect**.
- **The previous Video can go to the trash** if it is the user's own and nothing known uses it. The app reads every Breakdown in the workspace folders and [every shared one it knows of](drive-sharing.md#shared-library-and-moves).
  If one can't be read or uses the Video, nothing is asked and the Video stays. Otherwise the question says that others may still use it, and
  **Keep Video** is the default. After **Move to trash** everything is checked again. A failure here is told apart from the Video change, which stands.
  A use that begins after the last check isn't seen ([#116](https://github.com/alexfeigin/dance-breakdown/issues/116)). Exported files and Local Breakdowns imported from them can't be checked, so the question names them.

**More → Clear all Cuts** in either editor asks before clearing start times.
Cut mode then retimes the existing Segments in order, including undo and skip.

**More → Delete Breakdown** saves unsaved edits first, for up to 5 s, so that Undo brings them back. If Drive doesn't get them, or both versions wait for
a decision, nothing is deleted and a message says why. Like **Delete** in the tile's menu, it moves only the document to the [Trash](trash.md), after
checking the revision and the rights. Its Video stays in Videos.

Tests: [Videos in Drive](../testing.md#videos-in-drive).
