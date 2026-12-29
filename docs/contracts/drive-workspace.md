# Drive Workspace

The Drive Workspace folders of an account, and the library that shows what is in them. Code: `discoverWorkspace` in
[`drive.ts`](../../src/lib/drive/drive.ts) finds the folders, and [`driveWorkspace.ts`](../../src/composables/driveWorkspace.ts) holds the library's state.

## Finding the folders

- **Per account.** The folder IDs are cached in localStorage under the account's permission ID, the parent folder and the folder name. One account
  never sees or writes another's. **Reset local data** keeps them.
- **A known folder is used** while it exists, isn't trashed and is owned by the account. Its name in Drive doesn't matter.
- **A known folder that is trashed, missing, inaccessible or no longer owned is never replaced silently**, because lost access also looks like
  a 404. The app names the account and asks before it uses another folder of that name or creates one. After a no the
  known ID is kept, so restoring access in Drive restores the workspace.
- **Without a known one**, the account's only owned folder with the expected name is used. If there is none, it is created. Folders of others don't count.
- **More than one candidate** stops the connection before any question or write. The user must rename the extras in Drive.
- **Nothing is created from uncertain information**: an incomplete listing, an expired grant, a limit or a passing
  failure. The known IDs stay. Only a 404 about the folder itself counts as missing.
- **After a lost response**, the next try finds the folder by its name, or by the ID that was asked for, as for [any folder](drive-documents.md#when-something-interrupts-drive-work).
- **One tab at a time** looks for the folders, held by a Web Lock. Without Web Locks (Safari before 15.4), and in other browsers, two first connections at the
  same moment can make two. A browser that doesn't know the folders finds them only by name, so a renamed one is made again there. Recognizing
  folders across devices is an idea in [#2](https://github.com/alexfeigin/dance-breakdown/issues/2).

## Drive cards

The library shows what is in the open folder. A Breakdown's tile has its file name at once and its content when the preview is loaded, four at a time in
the listed order. Loading previews never downloads a Video or writes to Drive. Folders inside the open one aren't read ahead.
The first tile inside every folder, `..`, goes up one level.

**Tiles that look the same** apart from their date get a line that tells them apart: how many Cuts, or how many Segments with notes, if that
differs. Those still alike are numbered by creation time, such as "1 of 2 alike". It uses only loaded previews and compares the tiles of
one grid. Two Breakdowns that differ only in their recording, the text of their notes, or a part of the song or description that a
narrow tile can cut off are numbered. Deleting one
renumbers the rest. Code: [`lookalikes.ts`](../../src/lib/breakdown/lookalikes.ts).

**Footers in one row line up**, for local, Drive and Video tiles, also when the details of one wrap. Browsers without CSS
subgrid align only the bottom edges.

**Previews** ([`documentCache.ts`](../../src/composables/documentCache.ts)) are confirmed versions only, never unsaved edits, Video bytes or credentials.

- **They never authorize anything.** [Opening](drive-documents.md#opening) and every action still ask Drive.
- **They are checked every five minutes** for the Breakdowns folder shown last, also while the user is in Videos. Each check asks for the current access and checksum,
  and downloads only what changed. One confirmed less than a minute ago is skipped. A confirmed save replaces the preview, and no older answer can undo that.
- **One is dropped only when the file can't be shown any more**: Drive denies access, answers 404, reports it trashed or returns damaged content.
  After any other failure the last confirmed preview stays, and the next check or opening the Breakdown tries again.
- **When the connection ends**, requests stop, and the previews stay readable for the [tiles on screen](drive-session.md#without-a-connection).

### Remembered across reloads

A refresh changes nothing on screen (owner decision). The listings and previews are kept per account in an IndexedDB database that
[`driveViewCache.ts`](../../src/lib/drive/driveViewCache.ts) owns, with the Breakdown under its old name, `plan`. A preview is checked like the document and used only if its content gives the checksum stored with it, so one of a file that the app didn't write is read from Drive again. Its key has the version of documents, so no version of the app uses one of another format. Backup
and import never touch it.

- **A page that loads with a [remembered token](drive-session.md#remembered-connection)** shows that account's listing and previews at once. Drive
  then confirms the folders, the listing and each preview in place. The tile of a file that isn't accessible any more can show until Drive answers.
- **Every visited folder** is remembered, and which one was open, so a reload returns to it. A visited folder shows at once and is refreshed in
  the background. A folder never visited loads before it shows, and **Refresh** always waits for Drive.
- **A refresh that fails** leaves the remembered listing, and a [message](messages.md) says that it may be out of date. A folder that can't be shown at all says so in its place.
- **An answer changes the screen only if its folder is still shown.** Otherwise it only updates what is remembered.
- **What the user just did isn't undone by a late listing.** An answer that was requested before a move, a deletion or a new file, or up to 10 seconds after it, because Drive's
  listings lag, can neither bring an item back into a folder it left nor drop one that arrived. The Workspace's `asking` sees to that.
- **Every write checks Drive itself**, so nothing acts on a remembered copy.
- **Only a live connection writes here**, in order, so nothing written late brings data back after Disconnect.
- **Disconnect** and [reset](local-persistence.md#desired-behaviour) wipe it for every account. Switching accounts and an expiry keep it, and only the connected account's is shown.
- **Without storage** nothing is remembered. Video cleanup then
  [keeps the Video](drive-sharing.md#shared-library-and-moves), because it can't tell what other tabs opened.

## Create

**On this browser** and **Google Drive** each have a **Create** button beside their heading. Its place says where the Breakdown goes, and screen
readers hear "Create on this browser" or "Create in Google Drive". There is no global button.

- **Google Drive**: only with a folder of Breakdowns open that accepts new files, including an empty one. It is not there in
  Videos, in Recent or while moving something. In Videos, each Video that can be downloaded and is within the size limit has its own
  **Create Breakdown** button. A larger one shows the limit instead. [What they do](drive-documents.md#create-in-drive).
- **On this browser**: in the open [Local Folder](local-persistence.md#folders). It is not there while moving something, or
  while a search is shown from inside a folder, because results come from every folder.
- **Without a connection** the Drive buttons are disabled. At phone width **Reconnect** takes its place.

## Tile actions

Local and Drive Breakdowns offer the same actions, names and order, from one definition in
[`breakdownActions.ts`](../../src/lib/breakdown/breakdownActions.ts): **Open**, **View mode**,
**Printable handout**, **Duplicate**, **Export**, **Move to folder** and **Delete**. Drive adds **Share**.
This browser adds **Save to Google Drive**. Folders, **New folder**, moving and [deleting](trash.md) use the same controls on both sides. In Drive, Videos and other files can be deleted too.

- **Clicking a tile** opens the editor on both sides, like **Open** in its menu, also in
  Shared with you and Recent (owner decision). Without edit rights the
  Breakdown opens in View mode. Drive's live answer decides that, not the listing. **View mode**
  in the menu opens it without editing. In Drive, the tile's own address is the one to share, so its link, copied or opened in a new
  tab, shows View mode and takes no editing from another tab.
- **Rights.** The last listing decides what a menu shows. Without edit rights there is no
  **Open** or **Delete**, and **Delete** also needs trash rights. Breakdowns under Shared
  with you have no **Move to folder**. Drive decides again when an action runs.
- **Fresh data.** Export, Share and Delete read the current file from Drive first, and never use
  the preview. **Duplicate** [makes one at once](drive-documents.md#duplicate) from the current file. For a Breakdown of someone else it opens the
  [Save a copy](drive-documents.md#saving-a-copy) dialog.
- **Unsent edits.** If this browser holds a [draft](drive-documents.md#autosave-and-recovery) of
  the Breakdown for this account, Export, Share and Delete stop and say so. They would
  leave the edits out, or orphan them, and the tile doesn't show them. The editor does, so its Delete saves them first. **Duplicate** has them in it. Delete checks again after it took editing over. Draft storage
  that can't be read counts as a draft.
- **Another tab is editing.** Clicking the tile, **Open** and **Delete** take
  [editing](drive-documents.md#one-editing-tab) from that tab, which saves first. If it can't
  hand over, or its save changed the Breakdown, nothing is deleted.
- **Delete** goes ahead only if Drive still has the revision that the tile shows. Otherwise it
  updates the tile and asks the user to check it first. One that is damaged can be deleted too, if Drive still has the listed checksum.
- **Save to Google Drive** is a [private save](drive-documents.md#saving). A local Video that must be re-opened is re-opened in the editor.
  Deleting the Breakdown, here or in another tab, ends a save that hasn't started uploading.
  During the save, the tile can't delete or move the Breakdown, and its folder can't be moved or deleted. Neither can any folder in Drive.
  The document and every folder on its way appear in the Drive tiles at once, also a folder just chosen in Picker.

### Dragging tiles

Breakdowns, folders and Videos can be dragged into a folder, on this browser and in Drive. Code:
[`tileDrag.ts`](../../src/composables/tileDrag.ts) (mouse and touch), [`folderHover.ts`](../../src/lib/folderHover.ts) (which folder opens, and where a drop goes) and
[`moving.ts`](../../src/composables/moving.ts) (the one move, also used by the menu).

| Drop on | Result |
| --- | --- |
| A folder tile, `..` or a part of the folder trail | The item moves there. The folder on screen stays. |
| Anywhere else, after another folder opened during the drag | The item moves into the folder on screen, which stays open. |
| Anywhere else in the folder it started in | Nothing moves. |
| The bin | The item is [deleted](trash.md), and the starting folder is back. |
| Outside the library, or Escape | Nothing moves, and the starting folder is back, also after a reload. |

- **Holding a tile over a folder for 1 second** opens it, and the drag goes on inside. The folder fills while it waits. After that the pointer must move before anything
  under it counts, so a resting pointer never opens a second folder and a drop goes into the one that just opened.
- **The destination is fixed at the drop.** While a Drive folder is still loading, a drop on another folder goes there and one outside the library moves nothing.
  Any other drop goes into the folder that is loading, once Drive answers. A late listing changes neither the destination nor
  what is on screen.
- **The bin** shows only during a drag, and only while the user can delete the item. It runs the Delete of the menu, on the item in the folder
  the drag started in, and wins over a folder that is still loading. In Drive it deletes only the version that the tile showed when it was picked up.
- **The bin can appear under the pointer.** It counts only once the pointer has been outside it, so letting go right there changes nothing.
- **It hovers at the bottom center**, above the edge where the page scrolls, so scrolling never ends on it. On a phone it is smaller than a folder's tile. It may cover part of a folder (owner decision), but moves no tile, and every folder can be scrolled clear of it.
- **On a phone** a long press picks a tile up and a swipe scrolls. Near the top and bottom of the screen the page scrolls by itself.
- **Can't be dragged:** Shared with you, Recent, anything while searching, a Breakdown being saved to Drive or a folder with one, and Drive tiles without a connection or while Drive is loading.
- **Not a target:** the dragged folder and what is in it, a Drive folder that the last listing said the user can't add to, and the other library.
- **The drag ends and nothing moves** if the connection ends, or if the item was moved or deleted. A change in Drive that this page hasn't
  heard of is found by the checks of the move itself, which then says why nothing moved.
- **The browser's own drag and drop** isn't used: it doesn't report the end of a drag once the dragged tile has left the page, which happens when a folder opens.

### Moving

By drag, or with **Move to folder** in the menu: browse to the destination and choose **Move here**. Both check the item, its folder and the destination in Drive right then.

- **Within one library**, and only into a folder that accepts new files. The moved item shows in its new folder at once.
- **A move that changes who can open the item is the owner's call** and is never blocked (owner decision). Drive itself refuses what the user may not do.
- **It asks first**, and names the shared folders whose people
  may lose access or will gain it. It compares both paths as Drive has them right then, not as listed, and asks again if they changed while the question was open. Between two shared folders
  with exactly the same people and roles nothing is asked. The question keeps the user on the page. **Cancel** changes nothing.
  While choosing a destination from the menu, a notice says the same from the last listings.
- **People keep their access** where the owner moves an item out of a shared folder: [how](drive-sharing.md#access-after-a-move).
- **Every move offers [Undo](trash.md#undo)**, which also takes back [the access that the move added](drive-sharing.md#access-after-a-move).

### Search

One box appears with four or more Breakdowns on screen. It covers all local Breakdowns, in every folder, the open
Drive folder or Recent, and Shared with you at the top level. Folders inside the open one aren't searched,
and the page says so. A Drive file whose preview isn't loaded matches by file name only.

Tests: [Find and organise](../testing.md#find-and-organise).

## Recent

The six Breakdowns with the newest `viewedByMeTime`, which Drive keeps per account and
file. That includes Breakdowns shared with the account, and any viewed in Drive itself.
Code: [`driveRecent.ts`](../../src/composables/driveRecent.ts).

- **What counts as a view.** Opening a Breakdown sets the time once per opened page
  and account, after Drive confirmed the open. Retries, reconnecting, the three-second
  refresh and previews don't count. If Drive refuses the time, the Breakdown is only in this browser's list.
- **When it refreshes.** Showing the library, choosing **Recent** and **Refresh**. The tab
  appears once the list has an item. The list on screen comes from this browser until
  Drive answers.
- **The list lags.** An opened Breakdown is first at once. Each refresh combines Drive's
  list with the remembered one, then checks items by ID, and that answer decides. It goes
  on to older items until six can be opened.
- **Lost access** is a 404, trash or an answer without download rights, in that check or
  when opening. The item leaves the list. If Drive still finds it later, it returns.
- **Anything else is not lost access.** Being offline, an expired sign-in, a limit or an
  unclear denial keeps the item, for the whole list or for one file. The tab then says that
  the list could not be checked.
- **Opening from an outdated screen** waits for Drive. A 404 for a Breakdown this account
  already had here says "This Breakdown is no longer available to you." A link that was
  never opened keeps the usual message, because it can still need approval.
- **Remembered** per account, one entry per file, so tabs don't erase each other's. A view
  counts by its own time, whichever tab stores it, so a wrong clock can misplace an item. A refresh reads other tabs' items too.
  Disconnect wipes it, and reconnecting reads the list from Drive again.
- **Without a connection** the list stays like [the other tiles](drive-session.md#without-a-connection).
  Opening an item connects first.

## Video thumbnails

The Videos tab and Video chooser show Drive's own
[thumbnails](https://developers.google.com/workspace/drive/api/reference/rest/v3/files) for Videos that can be downloaded.
The browser loads them from Google without the app's token or a referrer, so a private one can depend on browser sign-in and cookie settings.
The app doesn't store them. Without one, a film icon shows.

Tests: [Create, save and reopen in Drive](../testing.md#create-save-and-reopen-in-drive), [Find and organise](../testing.md#find-and-organise), [Conveniences and layout](../testing.md#conveniences-and-layout).
