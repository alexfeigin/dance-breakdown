# Sharing Drive Breakdowns

The app invites single people, by email. Drive decides who may do what, for the Breakdown and its Video separately, and a
Breakdown never contains a list of recipients. For other audiences and settings the user opens the file in Drive.
Code: [`driveSharing.ts`](../../src/lib/drive/driveSharing.ts) and [`DriveShare.vue`](../../src/components/DriveShare.vue).

## Share and manage access

**Share** works on what is saved. The dialog reads the current files, rights and permissions from Drive, and each write checks them again. A change in Drive between that check and the write goes unnoticed.
An editor's draft isn't touched, and the document's refresh waits while the dialog is open.

- **Inviting:** the Breakdown as Viewer or Editor, and its Video as Viewer if **Include Video** is checked. It starts checked, but not for a
  Video that was changed since the dialog opened. Without it, access to the Video stays as it is. If Drive can't share the Video, the dialog says so and the button reads **Share without Video**.
- **No email is sent.** The user sends the copied link. If Drive refuses an address without a Google Account, that is said at the address, and nothing was shared.
- **The Breakdown goes first.** If its grant fails or isn't confirmed by a second look, the Video isn't tried, and the message says so. If only the Video fails, the Breakdown stays shared.
  Whatever is left undone or unconfirmed is a warning, not a success.
- **Trying again** reads both lists first and adds only what is missing. A stronger role is never lowered.
- **Matching an address** ignores capitals and the usual Gmail variants. Other aliases, hidden addresses and membership in a group can't be told apart.
- **Managing:** owners can change a role in the Breakdown or remove a grant from either file, one file at a time. An Editor of the Video can be made a Viewer, but not
  the other way around. Access that comes only from a folder is managed in Drive, and can remain after a direct grant was removed.
- **Someone who can open the Breakdown but not its Video** has a button that shares it with them. After a shared Breakdown got another Video, the dialog opens by itself for this. Closing it shares nothing.
- **Closing during a request** can't undo what Drive already received. A message says what came of it.

## Open a link

`#/drive/<fileId>` on the app's address, with the resource key if there is one. No credentials are in it.

- **The app needs a sign-in**, also for files that anyone with the link can open, and those still need the user's approval in Google Picker. Without one, Drive's own page shows a public
  Breakdown as raw JSON ([#69](https://github.com/alexfeigin/dance-breakdown/issues/69)).
- **A 404 can mean** that the app isn't approved for the file, that access is missing or that the file is gone. The page offers Picker for that file, browsing, a retry and Drive's page. A choice
  counts only if it is the file that was asked for.
- **One window for both files.** Google asks for approval per file, and the Breakdown can't be read before its own. So the link also
  names the Video (`video`, `videokey`), and Picker offers both. The user has to select both. A plain click selects
  one, so a hint explains how. Any part of the selection counts:
  - Only the Breakdown: it opens, and the Video keeps its own **Authorize Video** step.
  - Only the Video: the screen says so and still asks for the Breakdown.
  - A Video that isn't shared with the recipient is missing from the window. The
    Breakdown can still be approved.
- **The link is only a hint about the Video.** The Breakdown's own Video Reference
  decides, so a Video replaced after the link was sent gets the separate step.
  Links without `video` ask for the Breakdown alone.
- **Resource keys** are sent with every request for their file. The Video's comes from Picker, then the saved Breakdown,
  then a link that names the same Video. One from Picker stays with the account that chose it, for as long as the page is open.
  Opening or sharing never writes a key into the Breakdown. Links that need a key are not part of the MVP (owner decision), so only automated tests cover them.
- **It opens in View mode**, and [stays usable without its Video](drive-documents.md#opening).

## Shared library and moves

**Shared with you** lists every Breakdown this account can open but doesn't own, by `not 'me' in owners`, because `sharedWithMe` leaves out files shared
only through a folder. A Breakdown appears after its first approval, on any browser. Code: [`driveShared.ts`](../../src/composables/driveShared.ts).

- **When.** The Breakdowns root shows the tiles remembered in this browser at
  once, then refreshes. **Refresh** does the same. A remembered tile shows its name and preview until Drive answers. The opened
  page doesn't: [its notes wait](drive-documents.md#opening).
- **The list lags**, [usually by seconds to minutes](../drive-probe.md#the-shared-list). An opened Breakdown joins the tiles at once. After each
  complete listing, every listed or shown document is checked by ID, and that answer decides. A Breakdown the list leaves out stays while it
  opens by ID, also after a reload. One the list still holds after access was removed isn't shown.
- **Lost access** means Drive answers 404 or trash for that file. The tile,
  its preview, its Recent entry and its Video cleanup reference go.
- **Anything else is not lost access.** A failed or incomplete list keeps every
  tile and says it could not be checked. A denied, limited or failed check of one
  file keeps its tile.
- **Accounts.** The remembered list is stored per account, one entry per file, so
  tabs don't erase each other's. A 404 removes an entry only if no tab stored it
  since that check began. A Breakdown whose ownership moves to this account
  loses its tile but keeps its entry, because it can still use a Video. A late answer after
  a switch, expiry or Disconnect changes nothing. Disconnect clears the
  browser's copy, and reconnecting lists the files again.
- **Old entries** with only an ID and key count for Video cleanup and are checked with
  the list. Drive's answer turns each into a tile or drops it.
- **[Video cleanup](drive-documents.md#changing-videos-deleting-and-retiming)** reads the complete list from Drive before it offers
  to trash a Video, and again after the user agrees. Because Drive can leave out an approved Breakdown, those this browser has remembered, from any tab, count too.
  If either can't be read, the Video is kept. What neither knows can't be counted, which is why the question warns
  that others may still use the Video. The account's
  own Breakdowns outside the workspace folders are [#47](https://github.com/alexfeigin/dance-breakdown/issues/47).

### Access after a move

Moving an item [asks first](drive-workspace.md#moving) if that changes who can open it.

- **Out of a shared folder**, the owner's move gives people who had access through that folder a direct grant with the same role, without an email. It covers every
  shared folder that the item leaves.
- **Only confirmed access is restored.** The item's own permissions are read before the move, twice if someone from the folder is missing there, and again after it. The folder alone proves nothing. Whoever can't be
  confirmed is named, and so is anyone whose grant can't be made again exactly, such as one that expires. A role that may be outdated is read again, and left alone if it still can't be confirmed.
- **Link sharing** that came from the folder is restored with the same setting for whether people can find the item by searching.
- **If the permissions can't be read**, the item still moves, nothing is written, and the message says so.
- **The move and the grants are separate requests.** If they are interrupted, [a message asks to check Drive](drive-documents.md#when-something-interrupts-drive-work).

**Undo** puts the item back first. That ends what people had through the other folder. Then it takes back the direct
access that the move added: a grant is removed, and a raised role gets its old value.

- Drive can merge such a grant into the folder's. Then there is nothing to take back.
- Access that someone changed since stays, and so does all other access.
- Nothing changes if the item was moved again, or if anyone can now do more in its old folder than at the move, or for longer, because they would get
  access to the item unasked. The same holds if either can't be read. The message suggests **Move to folder**, which asks.
- Access that can't be taken back is reported. So was a grant that Drive didn't confirm during the move, which Undo doesn't know of.

Tests: [Share, and open a shared Breakdown](../testing.md#share-and-open-a-shared-breakdown).
