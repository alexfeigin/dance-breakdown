# Sharing Drive Breakdowns

[Issue #8](https://github.com/alexfeigin/dance-breakdown/issues/8) covers
individual invitations through Drive. No recipient list goes into a Breakdown.
The app uses the permissions API for the paired operation because the document
and Video have separate roles and can fail independently. Open either file
in Drive for other audiences and advanced permission settings.

## Share and manage access

**Share** works on a saved revision. The dialog reads live capabilities and
all pages of permissions. It checks the files again before writing. Share the
Breakdown as Viewer or Editor and optionally include its Video as Viewer.
**Include Video** starts checked for the original shareable recording.
Clearing it leaves Video access unchanged. If Drive cannot share the linked
Video, the dialog says so and the button reads **Share without Video**. New grants suppress
notification email. Send the copied link separately. If Drive rejects a silent
invitation because the address has no Google Account, use a Google Account
address or enable **Notify people** in Drive. The app never enables email
automatically. A rejected invitation is distinct from a lost response.

**Refresh** reads the current saved Breakdown and its linked Video.
A changed Video starts unchecked. Refreshing permissions leaves any editor
draft alone. Closing the dialog resumes the document refresh.

The document goes first. A failed or uncertain first grant stops the operation.
If a new document grant is missing from the next listing, check again once.
If still missing, skip the Video and tell the sender it was never attempted.
If only the Video fails, the document grant stands. A result that leaves part of the request
undone or unconfirmed is shown as a warning, not as a success. An invitation that Drive refused, with nothing
shared, is shown at the address. Retry reads both grant
lists and skips sufficient direct rights. The app matches the supplied email
case-insensitively and recognizes common consumer Gmail variants. Other aliases,
hidden addresses and indirect group membership may be indistinguishable.
Use the primary address and check Drive for indirect access. A concurrent
change between the final read and write remains possible.

Owners select a recipient’s role on the relevant file to see its actions.
Only one row expands at a time. Refreshing access closes the controls.
Owners can change a document role or remove a grant on either file. The app
can reduce Video Editor to Viewer but never offers to promote a Video Viewer.
Grants identified as inherited only are managed in Drive. Inherited access
may still apply after removing a direct grant. Changing the recording offers a Viewer grant to each
visible individual recipient who lacks a matching Video grant. Closing the
dialog makes no new grants. Closing during a request cannot undo a write
Drive already received. Reopen sharing to check the result.

## Open a link

Links retain the static site path and use the existing hash route with a
document ID and optional resource key. No OAuth or API credentials travel
in the link. Each Drive request uses the corresponding file's key. Sign-in
is required in the app, also for files that anyone with the link can open.
Such a file still needs the user's approval in Picker first. Signed-out visitors
can try Drive directly, which shows a public Breakdown as raw JSON and opens a
public Video in Drive's player. Showing them in the app instead is undecided: [#69](https://github.com/alexfeigin/dance-breakdown/issues/69).
See the [live checks](../drive-probe.md#signed-out-viewing--2026-12-24).

**Links that need a resource key** are not part of the MVP (owner decision,
24 December 2026). A new file didn't need one in the live checks. The app sends a
key when it has one, which only automated tests cover.

A 404 can mean missing app authorization, missing access or a missing file.
Offer a targeted Picker, general browsing, retry and a direct Drive link.
Both Picker paths check the selected ID.

**One window for both files.** Google asks for approval per file, and the
Breakdown can't be read before its own approval. The link therefore also
carries the Video's ID and optional resource key (`video`, `videokey`), and
the targeted Picker offers both files. The user has to select both. A plain click selects
one, so a hint explains how. Google shows only the files the recipient can open. Any part of the selection counts:

- Only the Breakdown: it opens, and the Video keeps its own **Authorize Video** step.
- Only the Video: the screen says so and still asks for the Breakdown.
- A Video that isn't shared with the recipient is missing from the window. The
  Breakdown can still be approved.

The link is only a hint. Once the Breakdown opens, its own Video Reference
decides, so a Video replaced after the link was sent gets the separate step.
Links without `video` keep working and ask for the Breakdown alone.

**The Video's resource key** comes from Google Picker, then the saved Breakdown,
then a link that names the same Video. While the page is open, every request for
the Video follows that order with the latest saved Breakdown: playback, the check on
returning to the tab, retries, **Share** and **Save a copy**. A key from Picker
stays with the account that chose it. Opening or sharing never writes a key into the Breakdown.

Open in View mode and retain annotations and Cuts if the Video fails.
[Video cache checks](drive-documents.md) still apply on every open.

## Shared library and moves

Google Drive is the source of **Shared with you** ([#17](https://github.com/alexfeigin/dance-breakdown/issues/17)).
The Workspace's `refreshShared` lists every document this account can open but
doesn't own, using `not 'me' in owners`. `sharedWithMe` leaves out files shared
only through a folder. A file appears in the list after its first approval,
on any browser.

- **When.** The Breakdowns root shows the tiles remembered in this browser at
  once, then refreshes. **Refresh** does the same.
- **The list lags.** An opened Breakdown joins the tiles at once. After each
  complete listing, every listed or shown document is checked by ID, three at a
  time, and that answer decides. A Breakdown the list leaves out stays while it
  opens by ID, also after a reload. One the list still holds after
  access was removed isn't shown.
- **Lost access** means Drive answers 404 or trash for that file. The tile,
  its preview, its Recent entry and its Video cleanup reference go. Nothing
  needs forgetting by hand.
- **Anything else is not lost access.** A failed or incomplete list keeps every
  tile and says it could not be checked. A denied, limited or failed check of one
  file keeps its tile.
- **Accounts.** The remembered list is stored per account, one entry per file, so
  tabs don't erase each other's. A 404 removes an entry only if no tab stored it
  since that check began. A Breakdown whose ownership moves to this account
  loses its tile but keeps its entry, because it can still use a Video. A late answer after
  a switch, expiry or Disconnect changes nothing. Disconnect clears the
  browser's copy, and reconnecting lists the files again.
- **Opened before #17.** Older versions remembered only the ID and key of each
  opened Breakdown. Those still count for Video cleanup and are checked with
  the list. Drive's answer turns each into a tile or drops it. A failed check keeps it for next time.
- **Video cleanup** reads the complete list from Drive itself before it offers
  to trash a Video, and again after the user agrees. If that fails, the Video is kept.
  Drive can leave out an approved Breakdown without calling the list incomplete.
  Breakdowns this browser has remembered, from any tab, count anyway.
  They are read again for each check, also after the user agrees. If they can't be
  read, the Video is kept. A shared Breakdown this browser hasn't remembered, or
  forgot on Disconnect, can't be counted if the list misses it. The question warns
  that others may still use the Video, and the trash can be undone. The account's
  own Breakdowns outside the workspace folders are [#47](https://github.com/alexfeigin/dance-breakdown/issues/47).

Known limits:
- A remembered tile shows its name and preview until Drive answers. The opened
  page doesn't: [its notes wait](drive-documents.md#opening).
- A Breakdown another tab opens between the last check and the trash request
  can't be counted. Neither can one that tab couldn't store. Trash can be undone.
- A Video key from Google Picker or a link lasts while the page is open. A
  Breakdown reopened from its tile can ask to authorize a Video that needs a key
  again, unless the Breakdown names the key. Such files are outside the MVP.
- How soon another browser shows a new approval depends on Drive's list. It
  usually took seconds to minutes, and one file stayed out for the whole test. Opening
  its link there needs no second approval and adds the tile. See the
  [live timings](../drive-probe.md#shared-list-and-one-approval--2026-12-22).

For [#20](https://github.com/alexfeigin/dance-breakdown/issues/20) the
owner can still move an item if the permission lookup fails. Report that
uncertainty and skip permission writes. When leaving a shared folder, compare
the item with every shared ancestor being left, by recipient ID. Recheck
missing item grants once. If still absent, report the recipient and never
infer access from the folder alone. After moving, restore confirmed lost
roles individually without email. A sufficient role may be stale, so check
it again. If it still appears without evidence of a sufficient direct grant,
report uncertainty and leave it alone. Drive may take longer to propagate
permissions than these checks allow.
Preserve link discovery settings. Report failures and skip grants whose
conditions cannot be reproduced, including expiring grants. A move and its
permission writes are separate operations. Review Drive if interrupted.

**Undo of a move** ([#84](https://github.com/alexfeigin/dance-breakdown/issues/84)) puts the item back first. That ends what people had through the other folder. Then it takes back the direct
access that the move added: a grant is removed, and a raised role gets its old value.
- Drive can merge such a grant into the folder's. Then there is nothing to take back.
- Access that someone changed since stays, and so does all other access.
- Nothing changes if the item was moved again, or if anyone can now do more in its old folder than at the move, or for longer, because they would get
  access to the item unasked. The same holds if either can't be read. The message suggests **Move to folder**, which asks.
- Access that can't be taken back is reported. So was a grant that Drive didn't confirm during the move, which Undo doesn't know of.

Tests: [Share, and open a shared Breakdown](../testing.md#share-and-open-a-shared-breakdown).
See the [live walkthrough](../drive-probe.md#sharing-walkthrough--2026-12-22).
