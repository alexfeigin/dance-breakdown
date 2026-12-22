# Google Drive MVP handoff

The [local-first workspace](https://github.com/alexfeigin/dance-breakdown/issues/3)
supports local editing and optional Google Drive discovery.
[#4](https://github.com/alexfeigin/dance-breakdown/issues/4) adds
[saving and opening private documents](contracts/drive-documents.md). Check GitHub blockers before starting work.
The experimental probe stays separate from the app.

## First session

1. Follow [the clean checkout instructions](drive-setup.md). Get the local tests
   and build passing before setting up Google. The tests run without credentials.
2. Read [the glossary](../GLOSSARY.md), [ADR 0001](adr/0001-store-videos-independently.md)
   and the [two-account report](https://github.com/alexfeigin/dance-breakdown/issues/1#issuecomment-7897135831).
   [#1](https://github.com/alexfeigin/dance-breakdown/issues/1) holds the full MVP
   requirements. [#2](https://github.com/alexfeigin/dance-breakdown/issues/2) holds deferred work.
3. Check the current queue with the GitHub CLI. The parent also carries
   `ready-for-agent`, so select unblocked children.

```sh
gh api --paginate repos/alexfeigin/dance-breakdown/issues/1/sub_issues \
  --jq '.[] | select(.state == "open" and .issue_dependencies_summary.blocked_by == 0) | "#\(.number) \(.title)"'
gh issue view 3 --json title,body,comments
```

At handoff, #3 opens the way for #4, the first end-to-end milestone. Save a
Local Breakdown with a recording, then play it with the same Cuts and remarks
in another browser. After #4, the workspace (#5), save recovery (#6), mobile
playback (#7) and sharing (#8) can proceed independently. Copies (#9) depend
on #7. Whichever of #5 and #8 lands second should verify the prompt to share a
replacement recording with existing recipients.

### Behaviour after #3

The behaviour #3 established is specified, with its limitations and tests, in
the [local persistence](contracts/local-persistence.md),
[Drive session](contracts/drive-session.md) and
[Drive Workspace](contracts/drive-workspace.md) contracts. This document keeps
the history of the experiments.

### App verification · 21 December 2026

- On macOS Chrome at localhost port 5174, two signed-in profiles connected
  and reconnected. One showed the existing test documents, the other an
  empty Breakdowns folder. Both showed the workspace folders. The existing
  local sample remained visible. After the second review, live sign-in in
  desktop Chrome again listed the test documents. No document was opened
  or shared.
- Isolated Chromium at 390 px started empty. With the loaded page offline,
  creation, editing and JSON backup passed. A legacy pending fixture superseded
  IndexedDB. Old plan, ID and slug routes worked. Reselecting a placeholder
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

## Implications for the app

Treat document access and recording access as separate steps. Keep the text readable if only the recording fails. Offer Picker for each failed link and keep an unrestricted file-type view available. A link alone was insufficient for first-time access in the two-account run.

The local experiment later added **Authorize linked document** and **Authorize linked video**. Both request a file-specific Picker view and verify the selection by ID. The live results above used the general Picker. The targeted controls still need validation.

## What Google documents

- [Drive scopes](https://developers.google.com/workspace/drive/api/guides/api-specific-auth) describe `drive.file` access to files created or opened with the app. A recipient's Drive access and their authorization for the app to open each file are separate questions. [Picker needs the numeric project number](https://developers.google.com/workspace/drive/picker/reference/picker.pickerbuilder.setappid) for this scope.
- For a link that fails by ID, test a [Picker view filtered by file ID](https://developers.google.com/workspace/drive/picker/reference/picker.docsview.setfileids) as a follow-up. This can focus selection on the intended document or recording without depending on its current filename. Google excludes inaccessible files. Keep the general Picker available for browsing.
- [External apps in Testing](https://support.google.com/cloud/answer/15549945?hl=en) allow up to 100 listed test users. Add both creator and recipient before either connects. Drive access falls outside the basic identity exception to the seven-day testing authorization expiry. Browser access tokens can expire sooner. Reload and reconnect after expiry.
- [Capabilities](https://developers.google.com/workspace/drive/api/guides/manage-sharing) reflect the current user's rights on each file. [Resource keys](https://developers.google.com/workspace/drive/api/guides/resource-keys) may be needed for link access. The probe sends each file's own ID/key pair in the Google resource key header.
- Google recommends [resumable upload sessions](https://developers.google.com/workspace/drive/api/guides/manage-uploads) for large videos. This probe sends one PUT per session and does not resume interrupted transfers. [Blob downloads](https://developers.google.com/workspace/drive/api/guides/manage-downloads) support byte ranges. A successful range request alone cannot establish smooth streaming.

## Optional local experiment

**Local spike only.** The probe and its npm scripts were never committed.
These steps require the original working directory with the local experiment. Check `npm run` for `drive:probe` and
`drive:build` and confirm `probe/index.html` exists before using these commands.
A branch named `spike/drive-issue-1` alone does not establish that the files
are there. If absent, use the app for the checks below as features land.

1. Follow [Drive development setup](drive-setup.md). Run one server on the
   registered origin. In a checkout with the probe, `npm run drive:probe`
   serves <http://localhost:5174/probe/>. The root URL opens the ordinary app.
2. Use separate browser profiles for owner A and recipient B and a private
   window for signed-out checks. Use disposable content. The probe writes
   real folders and files. Sharing changes are manual. Keep account details,
   tokens, file IDs and resource keys out of reports.
3. For phones, `npm run drive:build` writes to ignored `probe/build.local/`.
   This output contains the browser key. Use an approved HTTPS test host and
   a key and OAuth client configured for that origin. Keep the development
   server private.
4. Clear the probe cache and reload to release the in-memory token afterwards.
   Restore temporary grants and record any test files left in Drive.

## Two-account run

Record browser, account role, HTTP results and displayed content for each row. Open test links with **Open by ID** before using Picker. Test links contain the document ID and optional key in the fragment. Copy a fresh link after changing link sharing.

| Test | Steps | Live result |
| --- | --- | --- |
| Workspace | A connects and clicks **Find or create workspace** twice, then again in a second browser as A. Compare folder IDs and check My Drive. Repeat as B and check account separation. | Repeat lookup passed for A. B received distinct folders. Other browser pending. |
| Save and reopen | Save without inputs for two sample Cuts. Repeat with a single app JSON export and a local video. An empty recording selection saves without video. Open in another browser as A. Verify ordered Cuts, names, remarks and playback. | Samples with and without video passed in Chrome. Export and other browser pending. |
| Reuse | Choose the uploaded recording with **Select Drive video**. Save another document. Move and rename the recording in Drive, then check both documents and compare video IDs. | Pending |
| Restricted access | Before sharing, open as B and signed out. Grant B document Viewer only. Retry by ID, then **Open with Picker**. Check whether notes remain visible when video fails. | Both reads returned 404 before sharing. Picker restored the document alone. |
| Separate authorization | Give B video Viewer. Retry before picking the video. If denied, use **Authorize linked video** and retry **Load video**. | Separate Picker grant required in this run. |
| Roles and partial failure | Give B document Editor and video Viewer. Compare both sets of capabilities. As B use Drive's Share dialog to check whether each file can be shared independently. Record any difference. Revoke video, retry **Load video** after a cache hit, then revoke document and retry **Open by ID**. | Mixed capabilities verified. Both grants removed. Actual failed sharing and post-revocation reads untested. |
| Public link | On fresh disposable files grant anyone-with-link Viewer first for the document alone and then for both files. Use fresh private windows. Compare API-key reads with Drive's own links. When a resource key exists repeat with the key field cleared. Restore Restricted access. | Pending |

The test copy uses the existing single-plan export envelope with an experimental Drive video reference. It never reads the app database. If metadata upload fails after a video upload, the uploaded reference stays selected for retry until reload. Check My Drive for orphan files after failed requests. There is no automated sharing or production link handler.

## Mobile run

Use the same roughly 200 MB recording on both devices. Clear the cache, open the document and press **Load video**. Record the download time and storage estimate. Play, seek near the end, check native looping, reload, reconnect and load again. Compare a cache hit with a repeat after **Clear probe cache**. Replace the file contents in Drive and check that the new version downloads. Record memory failures, quota errors and whether the browser evicts the file after backgrounding.

Compare **Test first MiB** (HTTP 206 and elapsed time) with time to first playback and seeking in Drive's own streaming preview under the same network conditions. The probe buffers the full file for playback. It does not implement an authenticated streaming player.

| Device and browser version | Network, download, first frame | Storage, replay, eviction | Seeking, looping, range and preview | UX changes needed |
| --- | --- | --- | --- | --- |
| iPhone Safari | Pending | Pending | Pending | Pending |
| Android Chrome | Pending | Pending | Pending | Pending |

Record follow-up evidence against the corresponding ticket. Include actual browser or device results, what remains untested and any change to the preliminary verdict. If another scope appears necessary, document the failed case before changing authorization.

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
