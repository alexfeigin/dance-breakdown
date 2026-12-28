# Google Drive live checks

What was seen on live Google Drive, by date, and [what is still unverified](#remaining-verification).
This is evidence and history. The behaviour the app must have is in the [contracts](contracts/), and
[#1](https://github.com/alexfeigin/dance-breakdown/issues/1) holds the requirements. The oldest observations come from an
experimental probe that was retired in [#12](https://github.com/alexfeigin/dance-breakdown/issues/12).

## Renewing an expired connection · 28 December 2026

Desktop Chrome on macOS, for [#100](https://github.com/alexfeigin/dance-breakdown/issues/100), with an account that had already agreed. The token was asked for with a hint and an empty `prompt`.

- **From a click on an ordinary field**, a window of 590×830 opened and closed by itself after about 0.7 s, without a chooser or a question. The new token lasted 3599 s. The field stayed the page's active element.
- **While the old token was still valid**, it worked the same way. Drive accepted both tokens afterwards.
- **Without a click**, Chrome blocked the window, and Google reported `popup_failed_to_open`.
- **Not shown:** whether the window takes keys from someone who is typing, because the clicks were automated. The app therefore renews from clicks only. Not tried on a phone,
  in Safari, or with several Google accounts signed in.

## App verification · 21 December 2026

- On macOS Chrome at localhost port 5174, two signed-in profiles connected
  and reconnected. One showed the existing test documents, the other an
  empty Breakdowns folder. Both showed the workspace folders. The existing
  local sample remained visible. After the second review, live sign-in in
  desktop Chrome again listed the test documents. No document was opened
  or shared.
- Isolated Chromium at 390 px started empty. With the loaded page offline,
  creation, editing and JSON backup passed. A legacy pending fixture superseded
  IndexedDB. Old `/plan/`, ID and slug routes worked. Reselecting a placeholder
  video preserved a free-form name, Cut, notes and both role remarks in the
  backup. Reset returned to an empty list and backup import restored the item.
  The review follow-up also checked download and cancellation for a
  damaged pending save, recovery from IndexedDB and retention of a test
  Drive folder ID after reset. With IndexedDB blocked, the pending save
  stayed intact and its JSON backup imported in a fresh browser context.
  Playback and offline cold start remain untested.
- Vitest covered stable IDs across accounts, pagination, duplicate names,
  partial creation, delayed responses, denial, expiry during account
  selection, blocked pop-ups, missing configuration and storage failures.
  Same-tab switching between distinct live accounts, raw ID comparison,
  live denial and physical mobile devices remain unverified.
  The following observations belong to the earlier probe.

## Live observations · 2026-12-21

- Two workspace lookups returned identical root, Videos and Breakdowns IDs. The owner saved a video-free sample. A second tab using only the API key received HTTP 404 for its link. After owner authorization, opening by ID and selecting the file through Picker both restored the Cuts at 0 and 3.5 seconds, their notes and the first Segment's role remarks. Both tabs used the same Chrome profile.
- A second sample referenced a separately uploaded eight-second synthetic MP4 (1,598,556 bytes). The owner could read both files. A range request returned HTTP 206 and 1,048,576 bytes in 1.26 s. Full download took 1.00 s and the native player advanced. A repeat load reported a cache hit after checking Drive metadata. Timings exclude the metadata check.
- The video's reported version advanced from 5 to 8 to 9 without manual edits, then stayed at 9 for the cache hit. Check whether post-upload processing causes redundant downloads on larger files. These small desktop measurements cannot predict mobile performance.
- Before sharing the video-linked document, both a signed-out Incognito window and a second authorized account received HTTP 404 for the same document ID. The owner’s Drive UI confirmed Restricted access. A 404 alone cannot distinguish a missing file from a lack of access.
- The second account discovered a workspace with three distinct folder IDs, none overlapping the owner's workspace.
- After a direct Viewer grant, the recipient could preview the JSON in Drive. The app still got HTTP 404 by ID, even after that preview. Picker initially returned no filename match. Later, both the recent list and a repeat search showed the shared document. Time elapsed between attempts. We did not isolate previewing the file from waiting for it to appear.
- Selecting the document in Picker restored the Cuts and notes. Its MP4 returned 404 before and after the video Viewer grant, even after a Drive preview. The video-only Picker returned no search result. The general Picker found the MP4, and selecting it allowed the recipient to reopen the document with both files readable. The recipient downloaded the video in 1.34 s and later got a cache hit.
- As Viewer on both files, the recipient could download each but could edit and share neither. After upgrading only the document to Editor, its edit and share capabilities became true while both stayed false on the MP4. The owner removed the video grant first and the document grant second. Drive confirmed each was private. The recipient's probe cache was cleared. No post-revocation playback result was collected.

## Picker timing

The direct Drive link worked on the first attempt after sharing. Picker discovery lagged. Delayed indexing or cache invalidation could explain the gap. Neither the cause nor a fixed delay was measured. The video-only and general views were tried at different times, so the filter comparison is inconclusive too.

Repeat with fresh files shared at the same time. Leave one unopened and preview the other. At fixed intervals record visibility in general, filtered and ID-specific views without selecting anything. Record API reads separately before and after selection. Until then, offer retry and a Drive link without requiring a preview or promising a wait time.

The [#15 live run](https://github.com/alexfeigin/dance-breakdown/pull/15#issuecomment-7929175189)
saw the same lag. A Breakdown shared seconds earlier stayed out of the recipient's Picker
for about a minute, by browsing and by exact name, then appeared without any action by the
recipient. A folder shared at the same moment appeared at once. The
[sharing walkthrough](#sharing-walkthrough--2026-12-22) compares the Picker views.

## Implications for the app

Treat document access and recording access as separate steps. Keep the text readable if only the recording fails. Offer Picker for each failed link and keep an unrestricted file-type view available. A link alone was insufficient for first-time access in the two-account run.

The live results above used the general Picker. The probe's own file-specific controls were never validated live. The app's version of them was, in the [sharing walkthrough](#sharing-walkthrough--2026-12-22): selecting the linked document restored the notes, and selecting the linked video restored playback.

## What Google documents

- [Drive scopes](https://developers.google.com/workspace/drive/api/guides/api-specific-auth) describe `drive.file` access to files created or opened with the app. A recipient's Drive access and their authorization for the app to open each file are separate questions. [Picker needs the numeric project number](https://developers.google.com/workspace/drive/picker/reference/picker.pickerbuilder.setappid) for this scope.
- For a link that fails by ID, test a [Picker view filtered by file ID](https://developers.google.com/workspace/drive/picker/reference/picker.docsview.setfileids) as a follow-up. This can focus selection on the intended document or recording without depending on its current filename. Google excludes inaccessible files. Keep the general Picker available for browsing.
- [External apps in Testing](https://support.google.com/cloud/answer/15549945?hl=en) allow up to 100 listed test users. Add both creator and recipient before either connects. Drive access falls outside the basic identity exception to the seven-day testing authorization expiry. Browser access tokens can expire sooner. Reload and reconnect after expiry.
- [Capabilities](https://developers.google.com/workspace/drive/api/guides/manage-sharing) reflect the current user's rights on each file. [Resource keys](https://developers.google.com/workspace/drive/api/guides/resource-keys) may be needed for link access. The probe sent each file's own ID/key pair in the Google resource key header, and the app does the same.
- Google recommends [resumable upload sessions](https://developers.google.com/workspace/drive/api/guides/manage-uploads) for large videos. The probe sent one PUT per session and did not resume interrupted transfers. [Blob downloads](https://developers.google.com/workspace/drive/api/guides/manage-downloads) support byte ranges. A successful range request alone cannot establish smooth streaming.

## Two-account results

Desktop Chrome with two approved accounts. Results come from the probe, the app's
[sharing walkthrough](#sharing-walkthrough--2026-12-22) or the PR named.

| Check | Live result | Still open |
| --- | --- | --- |
| Workspace | Repeat lookup returned the same folders for the owner. The recipient received distinct folders. | A second browser on the same account |
| Save and reopen | Samples with and without video passed. In [#14](https://github.com/alexfeigin/dance-breakdown/pull/14) the app saved and reopened an export of one Breakdown linked to a synthetic MP4, with Cuts, role remarks and playback. | A second browser on the same account |
| Reuse | In the [#15 live run](https://github.com/alexfeigin/dance-breakdown/pull/15#issuecomment-7929175189) a linked recording still played after its owner moved it into a shared folder. In [#29](https://github.com/alexfeigin/dance-breakdown/pull/29) one copy referenced the original recording and another had its own. After the original's grant was removed, the independent copy played and the reusing copy kept its notes. | Renaming or moving a recording that two Breakdowns reference |
| Restricted access | The recipient and a signed-out window both received 404 before sharing. After document sharing, Picker restored the document alone. | None |
| Separate authorization | The recipient had to select the video in Picker separately, in the probe and in the app. | None |
| Roles and partial failure | Capabilities differed per file as granted. The app reported a granted document and an unconfirmed video separately. After revocation, playback was blocked and the notes stayed. | A live denied permission write on the second file |
| Public links | Readable signed out, each file on its own. See [signed-out viewing](#signed-out-viewing--2026-12-24). | The same reads from the published address |
| Links that need a resource key | Not run. New files didn't need a key. Not part of the MVP. | None planned |

The [#27 live review](https://github.com/alexfeigin/dance-breakdown/pull/27#issuecomment-7945623402) also recorded how Drive
reports inherited access on My Drive files:

- Permission reads include `permissionDetails` with an `inherited` flag.
- Moving a document out of a shared folder dropped the inherited grant at once in that run,
  and the app restored it as a direct grant. In the walkthrough below, a child's
  permission list lagged behind its newly shared folder. Don't rely on either timing.
- Moving it back absorbed the direct grant into the inherited one. Deleting that
  permission on the document then returned 403.
- A silent invitation to an address without a Google Account returned 400.

## Remaining verification

- **A second browser on the same account, renaming a recording, moving one that two
  Breakdowns reference, and a denied second permission write:** requirements of [#1](https://github.com/alexfeigin/dance-breakdown/issues/1)
  that tests cover with a fake Drive only.
- **iPhone Safari and Android:** follow the [physical device protocol](drive-video-checks.md#physical-device-protocol).
  The probe collected no phone measurements.
- **Signed-out reads from the published address:** they passed on localhost only. The
  released site has its own browser key ([#39](https://github.com/alexfeigin/dance-breakdown/issues/39)).
  The app itself can't read signed out, because every Drive request it makes
  carries a sign-in token. To repeat such a read, send this from a page on the origin
  the browser key allows, without an `Authorization` header:

  ```text
  GET https://www.googleapis.com/drive/v3/files/FILE_ID?supportsAllDrives=true&fields=id,mimeType,size&key=BROWSER_KEY
  X-Goog-Drive-Resource-Keys: FILE_ID/RESOURCE_KEY
  ```

  Replace `fields` with `alt=media` to read the content. Omit the resource key header
  for the comparison without a key. Each file needs its own ID and key.

Use disposable content and restore temporary grants afterwards. Keep account details,
tokens, API keys, file IDs and resource keys out of reports. Record evidence on the
matching ticket. If another scope appears necessary, document the failed case before
changing authorization.

## Undo of a move · 2026-12-27

Desktop Chrome on localhost with disposable content, for [#84](https://github.com/alexfeigin/dance-breakdown/issues/84). A second account was a Viewer of one folder.

- **Out of the shared folder:** the app asked, then gave the Viewer a direct grant on the Breakdown. The grant that Drive created had the same ID as the inherited one.
- **Undo** put it back. Its only grant was inherited again, at once and 3 seconds later. Nothing was left to take back.
- **Into the shared folder and Undo:** the Viewer gained inherited access, and had none after Undo.

- **A weaker role of one's own doesn't last under a stronger folder role.** A Viewer of the Breakdown who was an Editor of its folder had only the inherited
  Editor role in Drive's answer. It didn't matter whether the folder was shared before or after the Breakdown was in it. The Viewer role didn't return when the folder's grant was removed.
- **Editor through one folder, Commenter through the other:** after the move the person was a Commenter, and the app flagged that it couldn't confirm the access. Undo made them an Editor again.

All grants were removed and the files moved to trash.

## Sharing walkthrough · 2026-12-22

Desktop Chrome on localhost with two approved accounts and disposable content.
Two small synthetic WebM files received Viewer grants one second apart. Only
the first was opened in Drive. Its preview recognized the file but reported
it too small to play. Times below are seconds after the second grant, from
Picker's loaded callback. Manual sampling varied by several seconds.

| Picker view | First round | Second round |
| --- | --- | --- |
| General, visible grid | +13 neither | +53 neither |
| WebM filter | +30 neither | +64 neither |
| Both IDs | +37 both | +70 both |

No selection until after the second round. Signed-in metadata requests
returned 404 on both before sharing and again after sharing, including
after preview. After selecting the first file they returned 200 and 404.
Both permission deletions returned 204. Recipient reads then returned 404
on both. API-key reads without OAuth returned 404 throughout. These samples
establish neither a fixed wait nor a preview requirement.

With a separate Breakdown and test clip, the recipient followed the copied
app link. Targeted selection restored the notes and Cut in View mode. The
owner upgraded only the document to Editor and granted video Viewer
separately. Targeted video selection restored the player. A recipient note
edit synced and appeared for the owner. The shared card survived reload.
Removing video access blocked playback on reopen and left the edited notes.
Removing document access hid the notes and left a removable unavailable card.

A temporary development page exercised the paired share function with a
real document grant followed by moving the disposable recording to trash
before video revalidation. The result reported the successful grant and
unconfirmed video separately. This tested a live second-file read failure.
A denied permission write was exercised with the fake. In a separate owner
move, the new folder listed Viewer while the first child read still listed
only Owner. After the move the child listed Viewer and Owner. The timing
does not isolate when inheritance propagated or prove which write kept it.

All temporary grants were removed and disposable files and folder moved to
trash. No public grant or live key-required link was tested. Physical phone
checks remain with [#1](https://github.com/alexfeigin/dance-breakdown/issues/1).

## Shared list and one approval · 2026-12-22

Desktop Chrome with two approved accounts and disposable files created by this app,
shared as Viewer. Checks for [#17](https://github.com/alexfeigin/dance-breakdown/issues/17).

| Check | Result |
| --- | --- |
| Breakdown shared only through a folder, then approved | Listed by `not 'me' in owners`. Never listed by `sharedWithMe=true` |
| Breakdown shared directly, then approved | Listed by both queries |
| Time from approval to the list | One file within 9 s, a Breakdown and its video within about 10 s, one through a folder after about 57 s. Another Breakdown took about two minutes, longer than its own video |
| Picker with two IDs, one not shared with the recipient | Only the accessible file is shown. Selecting it works |
| Selecting two files | A plain click replaces the selection. ⌘ click adds to it. Both files opened by ID right after |
| A Breakdown that stayed out of the list | One of five was still missing more than 10 minutes after approval, also after its owner renamed it. Drive reported it as authorized and it opened by ID throughout. The cause is unknown |
| Tiles while the list lags | A just-approved Breakdown showed at once and after a reload, before the list had it |
| Disconnect, then reconnect | The browser's copy was wiped. Every listed Breakdown came back |
| The Breakdown missing from the list, after Disconnect | No tile until its link was opened. It then opened without Picker and its tile appeared |
| Rename and move by the owner | The tile stayed |
| Access removed, and later all files trashed | The tiles were gone on the next load |

A second browser signed in to the same account was not available. Reconnecting after
Disconnect is the closest live check. All grants were removed and the files moved to trash.

## Recent and last-viewed times · 2026-12-23

Desktop Chrome with two approved accounts and one disposable Breakdown. Checks for
[#34](https://github.com/alexfeigin/dance-breakdown/issues/34).

| Check | Result |
| --- | --- |
| Create a file, then download it through the API | Neither set `viewedByMeTime` |
| Owner sets `viewedByMeTime` | Checksum, revision and `modifiedTime` unchanged. The file's `version` went from 2 to 3 |
| Viewer sets it by opening the Breakdown | One request, answered 200, while the page kept checking for updates. Checksum, `modifiedTime` and the owner's own viewed time unchanged |
| Time from the write to the ordered list | About 1 s, against about 40 s in an earlier run |
| `orderBy=viewedByMeTime desc` with a file never viewed | It came last. One short list, so only one sample |
| First load with this version | Both accounts got a list from Drive that this version had never stored |
| Access removed while Recent was on screen | Opening it said it is no longer available. It left the list, also after a reload |
| Moved to trash | Left the list on the next check |
| Sign-in expired on the page | The list stayed with **Reconnect**. One click reconnected without the account chooser |
| Two reloads after expiry | The list was gone at first: the stored session had lost its account ID. With the record restored by hand, the list survived both reloads |

`modifiedTime` did change once, when the file was shared, before the Viewer opened it.

The lost account ID fits another open tab that still ran the previous version, which keeps only
the email when a sign-in expires. That tab was not identified. Two tabs of this version expiring
together keep the list in a browser test.

Not run live: Disconnect and reconnect, and a second browser on one account. Access was removed
and the file moved to trash.

## Signed-out viewing · 2026-12-24

One disposable Breakdown and its synthetic 127 kB MP4, created by the app. Checks for
[#28](https://github.com/alexfeigin/dance-breakdown/issues/28). Signed out means a fresh
Chrome context with no Google session. Its API reads came from a page on localhost
port 5174, with the browser key and no `Authorization` header. Sharing was changed in
Drive's own dialog, always as Viewer.

| Sharing | API, signed out | Drive link, signed out |
| --- | --- | --- |
| Both Restricted | 404 for both files | Google's sign-in page for both |
| Only the Breakdown public | Breakdown 200 with the whole file. Video 404 | Breakdown opened. Video asked for sign-in |
| Both public | 200 for both. The first 64 KiB of the video returned 206 | Both opened |
| Video Restricted again | Video 404, Breakdown still 200 | Video asked for sign-in |
| Both Restricted again | 404 for both | Google's sign-in page for both |

Each change showed on the next read, a few seconds later.

- **What Drive shows:** a public Breakdown opens as raw JSON, so a signed-out visitor
  gets the notes as code. The video opens in Drive's player. Pressing play there was not tried.
- **The app, signed out:** it asked for sign-in at every step and offered the Drive link.
- **The app, signed in without an individual grant:** both files were public, yet the app got
  a 404 for the Breakdown. Picker offered both files at once. Selecting both opened the
  Breakdown as **View only** and loaded the video.
- **Cached video after access was removed:** the open page dropped the video and kept the notes.
  A reload did the same, while the downloaded bytes were still on disk. After the Breakdown
  was restricted too, the page hid its notes, and the list showed no tile for it.
- **Resource keys:** neither file had one, and both opened without one. Drive reported
  `securityUpdateEligible: false` and `securityUpdateEnabled: true` for both, so the second flag
  alone doesn't mean a key is needed.

**Can signed-out viewing work on a static host?** Drive allows it from a browser page without
a backend, with the key that Picker already needs. The app would need a separate read-only path
without a sign-in token. Not tested: the published address, a large video, and Drive's limits
under many visitors. Recommendation for [#39](https://github.com/alexfeigin/dance-breakdown/issues/39):
release without it. The owner decides there, and [#69](https://github.com/alexfeigin/dance-breakdown/issues/69) holds the work.

Both files were set back to Restricted and moved to trash.

## Trash · 2026-12-27

Disposable folders and `.breakdown` files made by the app, in one test account, in desktop Chrome on
localhost port 5174. Checks for [#85](https://github.com/alexfeigin/dance-breakdown/issues/85).

| Step | What Drive did |
| --- | --- |
| List `trashed=true` with `drive.file` | Only files of this app. What is inside a trashed folder is listed too, with `explicitlyTrashed: false` |
| Trash with `appProperties.deletedAt` in the same request | Both stored. Sending `null` while restoring removes it |
| Trash a folder | In the trash list after about 0.7 s. The files in it still said `trashed: false` right after, and `true` later |
| Restore a folder | The files in it still said `trashed: true` right after, and were listed as live after about 1.1 s |
| Restore a file whose folder is in the trash | Drive moved it out of the library, to another parent |
| The same with `addParents` and `removeParents` in that request | It landed in the chosen folder and was listed there |
| Trash a file, then its folder, then restore the folder | The file came back too, although it had been deleted on its own |
| Any restored file | Left the trash list after about 1.2 s |

The owner of a file had `canTrash`, `canUntrash` and `canDelete`, in the trash and outside it.

Then with the app's own buttons, and a synthetic 2 kB WebM recorded in the page:

- **Undo** in the library and on the Trash page brought a Breakdown back, and its row left the Trash. Each took 2 to 4 seconds.
- **A folder** stayed away when switching between Videos and Breakdowns right after deleting it. Opened right after Undo, it
  showed the Breakdown in it after 4.4 seconds and kept it.
- **A used video** was deleted. The message said “1 Breakdown uses it.” The Breakdown opened without a player and
  offered its usual retry actions. After Restore the video played again.
- **A Breakdown whose folder is in the trash too** was restored to the top of Breakdowns, and the message said why.
- **A file in a folder that the app can't see** went back there.
- Items deleted with the app showed their date. Those deleted earlier were listed without one.
- A file of 0 bytes has no checksum in Drive, so the app doesn't delete it. The app never writes one.

- **Delete forever** removed a folder from Drive and from the Trash after the yes.
- **A Breakdown whose folder was deleted forever** had been deleted on its own before. It survived in Drive's trash, without any parent.
  Restore put it at the top of Breakdowns, and it was still there after Refresh.

One disposable folder is gone for good. All other disposable files are in Drive's trash.
