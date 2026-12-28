# Drive Workspace

Finding or creating the Drive Workspace folders for an account. Code:
`discoverWorkspace` and the Drive adapter in [`lib/drive.ts`](../../src/lib/drive/drive.ts).
The [in-memory fake](../../src/lib/__tests__/fakeDrive.ts) implements the same
operations as the network adapter. Extend both when adding Drive operations.

## Desired behaviour

**Identity is per account.** Folder IDs are cached in localStorage under the
account's permission ID, the parent folder and the folder name. One account
never sees or writes another account's IDs. **Reset local data** keeps them.

**A known ID is reused** while the folder exists, is owned by the account, is a
folder and is not trashed. Renaming the folder in Drive changes nothing.

**A known ID that stops working** (trashed, missing, no longer owned, or file
access denied) is never replaced silently, because lost access also looks like
a 404. The app names the connected account and uses an in-app dialog before it adopts a unique
replacement or creates a folder. If the user declines, the saved ID is kept, so
restoring access in Drive restores the workspace.

**Without a known ID**, discovery adopts the account's only owned folder with
the expected name. If there is none, it creates the folder. Unowned folders
with the same name are ignored.

**Ambiguity stops discovery** before any prompt or write: more than one owned
candidate means the user must rename the extras in Drive.

**Nothing is created from uncertain information**: incomplete listings, every
page not yet read, an expired grant, quota or rate limits, or a transient
failure. All of these leave the cache intact. Only a 404 on a file lookup
counts as a missing folder. A 404 from the account or listing endpoints
does not. Statuses map to messages in `responseError`.

**A lost response after a create** is safe. The retry finds the created folder
by name and reuses it.

**A superseded discovery** writes nothing to the cache after its signal
aborts.

## Drive cards

The Breakdowns list shows each live child of the selected Breakdowns
folder. JSON and .breakdown files get a clickable filename immediately.
Up to four previews load in parallel. Each checks current metadata and
reads the document, keeping the original list order. A failure with no earlier
preview leaves a clickable filename. Folder tiles open by ID. The first tile inside every folder, `..`, goes up one level. To move an item,
[drag its tile](#dragging-tiles), or choose **Move to folder** in its three-dot menu, browse to the destination and choose **Move here**.
[Tile actions](#tile-actions) are the same for local and Drive Breakdowns.
No preview loads the referenced Video or writes to Drive. Confirmed previews
are remembered in this browser (see below).

**Tiles that look the same** apart from their date get a line that tells them apart
([#53](https://github.com/alexfeigin/dance-breakdown/issues/53)): how many Cuts, or how many Segments with notes, if that
differs. Those still alike are numbered by creation time, such as "1 of 2 alike". It uses only loaded previews and compares the tiles of
one grid. Two Breakdowns that differ only in their recording, the text of their notes, or a part of the song or description that a
narrow tile can cut off are numbered. Deleting one
renumbers the rest. Code: [`lookalikes.ts`](../../src/lib/breakdown/lookalikes.ts).

**Footers in one row line up**, for local, Drive and Video tiles, also when the details of one wrap. Browsers without CSS
subgrid align only the bottom edges.

[Owner feedback on #14](https://github.com/alexfeigin/dance-breakdown/pull/14#issuecomment-7912437025)
extended the preview lifetime to the connected grant. The
[document cache](../../src/composables/documentCache.ts) keeps validated JSON
in memory across navigation. Every five minutes it refreshes documents in the last selected Breakdowns
folder in parallel, skipping overlapping sweeps. Browsing Videos or choosing a
Video leaves the sweep on that Breakdowns folder. A save, move or trash that
changes the root listing keeps it in the sweep when the root was being swept. Each sweep checks
current permissions and SHA-256. Only changed or unverifiable documents
need another JSON download. A click shares an
in-flight read.

A failed read drops the preview, here and in browser storage, only when the file can't be
shown any more: Drive denies access, answers 404 (which can mean lost access), reports it
trashed, or returns damaged content. After any other failure, such as a lost connection, a
rate or quota limit or a Drive 5xx, the last confirmed preview stays unchanged. The next sweep or opening the
Breakdown tries again. A kept preview never authorizes access: [opening](drive-documents.md#opening)
and every action still ask Drive. A document confirmed less
than a minute ago is skipped, so a listing replaced right after a sweep isn't
checked twice. Replacing the grant, disconnecting or expiry aborts requests
and stops the timer. After an expiry the previews can still be read for the
[tiles on screen](drive-session.md#without-a-connection). A rejected token drops no preview.

### Remembered across reloads

The owner expects a refresh to change nothing on screen
([#21](https://github.com/alexfeigin/dance-breakdown/issues/21)). The last root
listing and every confirmed preview are kept per account in the
`dance-breakdown-drive` IndexedDB database, which
[`driveViewCache.ts`](../../src/lib/drive/driveViewCache.ts) owns. A stored preview is
`{ file, plan }`: `plan` is the Breakdown, under its old name. Local backup
and import never touch it. [Reset](local-persistence.md#desired-behaviour) wipes it, because it disconnects.

- **A page loads with a remembered token** ([session contract](drive-session.md#remembered-connection)):
  that account's listing and previews show at once, inside the restored grant.
  Discovery then confirms the folders and listing in place, and the first sweep
  checks each preview's access and checksum. Unchanged documents cost a
  metadata request only. If Drive rejects the token, the grant ends and the view
  stays [without a connection](drive-session.md#without-a-connection). The tile of a revoked file
  can show until Drive answers. Opening
  someone else's document [waits for Drive](drive-documents.md#opening).
- **Folder listings.** Every visited folder's listing is remembered too, along
  with the folder last shown, so a reload returns to it. Switching tabs or
  opening a visited folder shows the remembered listing at once and refreshes
  it in the background. The answer replaces the screen only if that folder is
  still shown. Otherwise it only updates the remembered copy. A failed refresh
  leaves the remembered listing, and a [message](messages.md) says that it may be out of date. A folder that can't be shown at all says so in its place. **Refresh** always waits for
  Drive, and a folder never visited loads before it shows. Moves and trash
  update the remembered source listing. An answer requested before one of them, including
  discovery's, can't put the item back in any folder it left, however often it moved, unless it returned there:
  the Workspace's `asking` takes it out. An answer requested up to 10 seconds after the change counts too, because Drive's listings lag. In the same way, such an answer can't drop what was created or saved here after it was requested. Every write re-checks Drive itself, so
  nothing acts on a remembered copy.
- **Shared Breakdowns** are remembered with the view, per account, and checked
  as the [sharing contract](drive-sharing.md#shared-library-and-moves) describes.
- **Any new connection** starts its cache from that account's remembered
  previews, so reconnecting after expiry or switching back shows them at once.
- **Writes** happen only while their grant is active. Writes and wipes run in
  order, so nothing written late can bring data back after Disconnect.
- **Disconnect** wipes every account's remembered view. Switching accounts keeps
  each account's data but shows only the connected account's. Expiry keeps it.
- Storage that is unavailable means nothing is remembered. Video cleanup then
  [keeps the Video](drive-sharing.md#shared-library-and-moves), because it can't tell what other tabs opened.

[Opening a card](drive-documents.md) shows its snapshot immediately while
checking the latest access and revision. A confirmed save updates the
snapshot and supersedes older background reads. The cache never holds
unsaved edits, Video bytes or credentials.

## Create

**On this browser** and **Google Drive** each have a **Create** button beside their heading
([#49](https://github.com/alexfeigin/dance-breakdown/issues/49)). Its place says where the Breakdown goes, and screen
readers hear "Create on this browser" or "Create in Google Drive". There is no global button.

- **Google Drive**: only with a folder of Breakdowns open that accepts new files, including an empty one. It is not there in
  Videos, in Recent or while moving something. In Videos, each Video that can be downloaded and is within the size limit has its own
  **Create Breakdown** button. A larger one shows the limit instead. [What they do](drive-documents.md#create-in-drive).
- **On this browser**: in the open [Local Folder](local-persistence.md#folders). It is not there while moving something, or
  while a search is shown from inside a folder, because results come from every folder.
- **Drive has no file yet** when the editor opens. A new Breakdown that was left unsaved has no tile. It is listed above the folders
  as **Not in Drive yet**, with **Open** and **Discard**.
- **Without a connection** the Drive buttons are disabled. At phone width **Reconnect** takes its place.

## Tile actions

Local and Drive Breakdowns offer the same actions, names and order
([#35](https://github.com/alexfeigin/dance-breakdown/issues/35)), from one definition in
[`breakdownActions.ts`](../../src/lib/breakdown/breakdownActions.ts): **Open**, **View mode**,
**Printable handout**, **Duplicate**, **Export**, **Move to folder** and **Delete**. Drive adds **Share**.
This browser adds **Save to Google Drive**. Folders, **New folder**, moving and [deleting](trash.md) use the same controls on both sides. In Drive, Videos and other files can be deleted too.

- **Clicking a tile** opens the editor on both sides, like **Open** in its menu, also in
  Shared with you and Recent (owner decision, 24 December 2026,
  [#71](https://github.com/alexfeigin/dance-breakdown/issues/71)). Without edit rights the
  Breakdown opens in View mode. Drive's live answer decides that, not the listing. **View mode**
  in the menu opens it without editing. In Drive, the tile's own address is the one to share, so its link, copied or opened in a new
  tab, shows View mode and takes no editing from another tab.
- **Rights.** The last listing decides what a menu shows. Without edit rights there is no
  **Open** or **Delete**, and **Delete** also needs trash rights. Breakdowns under Shared
  with you have no **Move to folder**. Drive decides again when an action runs.
- **Fresh data.** Export, Share and Delete read the current file from Drive first, and never use
  the preview. **Duplicate** [makes one at once](drive-documents.md#duplicate) from the current file. For a Breakdown of someone else it opens the
  [Save a copy](drive-documents.md#saving-a-copy) dialog, which reads it too. **Printable handout** opens the [handout](drive-documents.md#handout).
- **Unsent edits.** If this browser holds a [draft](drive-documents.md#autosave-and-recovery) of
  the Breakdown for this account, Export, Share and Delete stop and say so. They would
  leave the edits out, or orphan them, and the tile doesn't show them. The editor does, so its Delete saves them first. **Duplicate** has them in it. Delete checks again after it took editing over. Draft storage
  that can't be read counts as a draft.
- **Another tab is editing.** Clicking the tile, **Open** and **Delete** take
  [editing](drive-documents.md#one-editing-tab) from that tab, which saves first. If it can't
  hand over, or its save changed the Breakdown, nothing is deleted.
- **Delete** goes ahead only if Drive still has the revision that the tile shows. Otherwise it
  updates the tile and asks the user to check it first. It moves the file to Drive's [Trash](trash.md) under the
  same checks as the editor. One that is damaged can be deleted too, if Drive still has the listed checksum.
- **Save to Google Drive** follows the [private save](drive-documents.md#saving). It shows its
  progress above the local tiles. A local Video that must be re-opened is re-opened in the editor.
  Deleting the Breakdown, here or in another tab, ends a save that hasn't started uploading. Its
  tile can't delete or move it during the save, and its folder can't be moved or deleted. Neither can any folder in Drive. The document and every folder on its way appear in the Drive tiles at once, also a folder just chosen in Picker.

### Dragging tiles

Breakdowns, folders and Videos can be dragged into a folder, on this browser and in Drive ([#84](https://github.com/alexfeigin/dance-breakdown/issues/84)). Code:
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
- **The bin** ([#86](https://github.com/alexfeigin/dance-breakdown/issues/86)) shows only during a drag, and only while the user can delete the item. It runs the Delete of the menu, on the item in the folder
  the drag started in, and wins over a folder that is still loading. In Drive it deletes only the version that the tile showed when it was picked up.
- **The bin can appear under the pointer.** It counts only once the pointer has been outside it, so letting go right there changes nothing.
- **It hovers at the bottom center**, above the edge where the page scrolls, so scrolling never ends on it. A halo sets it apart from the tiles. On a phone it is smaller than a folder's tile. It may cover part of a folder (owner decision, 27 December 2026), but moves no tile, and every folder can be scrolled clear of it.
- **On a phone** a long press picks a tile up and a swipe scrolls. Near the top and bottom of the screen the page scrolls by itself.
- **Can't be dragged:** Shared with you, Recent, anything while searching, a Breakdown being saved to Drive or a folder with one, and Drive tiles without a connection or while Drive is loading.
- **Not a target:** the dragged folder and what is in it, a Drive folder that the last listing said the user can't add to, and the other library.
- **The drag ends and nothing moves** if the connection ends, or if the item was moved or deleted. A change in Drive that this page hasn't
  heard of is found by the checks of the move itself, which then says why nothing moved.
- **Every move offers [Undo](trash.md#undo)**, also from the menu. In Drive it also takes back [the access that the move added](drive-sharing.md#shared-library-and-moves).
- **The browser's own drag and drop** isn't used: it doesn't report the end of a drag once the dragged tile has left the page, which happens when a folder opens.

### Search

One box appears with four or more Breakdowns on screen. It covers all local Breakdowns, in every folder, the open
Drive folder or Recent, and Shared with you at the top level. Folders inside the open one aren't searched,
and the page says so. A Drive file whose preview isn't loaded matches by file name only.

Tests: [Find and organise](../testing.md#find-and-organise).

## Browsing and recent files

[Issue #5](https://github.com/alexfeigin/dance-breakdown/issues/5) adds navigation
in both libraries. The grant holds the last folder path, the Recent list and known
document IDs. Disconnect and replacement discard that state. After expiry it is only shown. What the browser
remembers of it is described above and [below](#recent). The account menu opens from the
account name. Google Picker opens accessible
files in place. Its selection supplies an ID and optional resource key.
Drive checks permission separately for the document and Video. The
[shared library](drive-sharing.md#shared-library-and-moves) comes from Drive's own list,
independently of Recent.

### Recent

Google Drive is the source of **Recent** ([#34](https://github.com/alexfeigin/dance-breakdown/issues/34)):
the six Breakdowns with the newest `viewedByMeTime`, which Drive keeps per account and
file. That includes Breakdowns shared with the account, and any viewed in Drive itself.
The Workspace's `viewed` and `refreshRecent` are the only writers of the list.

- **What counts as a view.** Opening a Breakdown sets the time once per opened page
  and account, after Drive confirmed the open. Retries, reconnecting, the three-second
  refresh, previews and the sweep don't count. A failed write is ignored: the Breakdown
  opens, and stays in this browser's list.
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
  counts by its own time, whichever tab stores it: an older answer never replaces it, and
  a full list makes room by what every tab stored. A refresh reads other tabs' items too.
  Disconnect wipes it, and reconnecting reads the list from Drive again.
- **Without a connection** the list stays like [the other tiles](drive-session.md#without-a-connection).
  Opening an item connects first.

Known limits: the time comes from this device's clock, so a wrong clock can misplace an
item. A view that Drive refused shows only in the browser that opened it. Listed files outside
the workspace folders aren't counted by Video cleanup ([#47](https://github.com/alexfeigin/dance-breakdown/issues/47)).

Browse and Refresh check the breadcrumb IDs and read every page. A visited
folder shows its [remembered listing](#remembered-across-reloads) while that check runs. If a folder
has moved, browse again from the library root. A new folder requires permission
to add children. Move checks both paths and the current parent, then changes
parents within one library. The destination must allow adding children.
Owners may move items into and out of shared folders: a move that changes
inherited access is the owner's call and is never blocked
([owner decision](https://github.com/alexfeigin/dance-breakdown/pull/15#issuecomment-7919764977)).
**A move that changes who can open the item asks first**, by drag and from the menu, and names the shared folders whose people
may lose access or will gain it. It compares both paths as Drive has them right then, not as listed, and asks again if they changed while the question was open. Between two shared folders
with exactly the same people and roles nothing is asked. The question keeps the user on the page. **Cancel** changes nothing.
While choosing a destination from the menu, a notice says the same from the last listings.
For owner moves both explain that the app will try to
[preserve inherited roles](drive-sharing.md) and flag any access it cannot
confirm. For other moves they warn that people may lose access. Drive still
refuses a move the user cannot make, and its error is shown.
After Drive confirms a move, the returned item is in the remembered listing of the
destination at once, and in any listing of it that was requested before. If a response is lost, check Drive
before retrying a folder create (unfiled).

Previews stay scoped to the selected folder. Switching stops the old queue.
In-flight reads can finish into the grant cache by ID without blocking new cards.
A recursive preview crawl would add requests for folders the user might never
visit, competing with live permission checks. Only cleanup scans recursively.

The [folder browsing handoff](https://github.com/alexfeigin/dance-breakdown/issues/5#issuecomment-7912256465)
records recursive prefetch as an optional optimization for that view.

## Video thumbnails

The Videos tab and Video chooser use the optional
[Drive thumbnailLink](https://developers.google.com/workspace/drive/api/reference/rest/v3/files)
from the current folder listing for downloadable video files. The browser
loads images lazily from Google image hosts without an app bearer token or
referrer. Private previews may depend on browser sign-in and cookie settings.
No app thumbnail cache, proxy or Video download is involved. Missing, expired
or blocked previews show a film icon. Refresh requests a new listing and
rechecks capabilities. As with existing cards, a preview already on screen
can remain until refresh, navigation or grant loss.

## Current limitations

- Discovery is serialized per account with Web Locks, within one browser only.
  Separate browsers and devices can still race. Without Web Locks (Safari
  before 15.4), two tabs can too.
- A fresh browser finds folders by name only. After a rename on another
  device, or simultaneous first connections, duplicate roots are possible.
  Cross-device identity is tracked in
  [#2](https://github.com/alexfeigin/dance-breakdown/issues/2).
- Replacement candidates are listed before the confirmation dialog opens. A
  folder restored while the dialog is open is not noticed.

## Tests

[Create, save and reopen in Drive](../testing.md#create-save-and-reopen-in-drive), [Find and organise](../testing.md#find-and-organise), [Conveniences and layout](../testing.md#conveniences-and-layout).
