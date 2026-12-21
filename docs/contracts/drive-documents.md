# Private Drive Breakdowns

[Issue #4](https://github.com/alexfeigin/dance-breakdown/issues/4) covers an explicit
save and a second browser opening the file through its own Drive session.

## Format and identity

The Drive file ID identifies the document. The filename is set at creation.
Changing a title leaves the Drive filename alone. A `.breakdown` is a UTF-8
JSON single-plan export (app `wcs-sequence-planner`, schemaVersion 1, kind
`plan`, one item in `plans`). The revision timestamp supplies `exportedAt` so
retrying unchanged content produces the same bytes. IDs, optional Cut times,
ordered Segments and annotations round-trip without local import normalization.
The video field is null, the existing YouTube object, or
`{ "kind": "drive", "id": "…", "resourceKey": "…" }` with the key omitted
when absent. No video bytes, grants or recipients are added. Local import
remains separate and creates fresh IDs. It does not restore Drive links.

## Saving

- **Save to Google Drive** identifies the account and asks for confirmation.
  A missing video requires reselection. A video is never detached as
  a way to continue a failed save.
- Before creating files, check that the target folder is owned and private.
  No permission, share, trash or source-file operations are issued.
  Checksum matching can reuse a downloadable owned video in Videos.
  Cancelling a save interrupts the current listing request and stops paging
  without disconnecting the account.
  The video and document each have their own generated ID and upload session.
- Within the page, reservations are keyed by permission ID, folder ID and
  SHA-256. Retry checks the reserved ID, including after an interrupted PUT.
  A 404 allows a create with that same generated ID only. No overwrite.
  Failure to verify the returned ID and checksum keeps the local work.
- [Local removal](local-persistence.md) additionally checks the active grant,
  selected File, current in-memory revision and stored revision. Edits during
  the upload can leave a saved Drive revision and a newer Local Breakdown.
  The retained copy stays independent. Saving its changes creates a new
  Drive document. To update the first file, open it from the Drive list.
- **Save changes** only updates a dirty document after rechecking edit access.
  Changes while saving stay dirty. Navigation asks before discarding them.
  Expiry hides the document, releases playback and requires the original
  account and a successful read before showing in-memory edits again.
  With no unsaved edits, reconnecting as another account opens the same
  file ID using that account's access. Failure shows the normal Drive error.

## Opening

The workspace opens a file in View mode at `#/drive/<fileId>`. The document
and video each require their own metadata and download access. A
[cached preview](drive-workspace.md#drive-cards) from this grant is immediately
readable during the access check. Save to Google Drive seeds this preview
with the confirmed document, including the uploaded video’s Drive reference. This means a revoked document can briefly
remain visible until Drive replies. Failed checks hide the snapshot. Editing
and video download wait for confirmation. Matching SHA-256 skips the second
JSON download. Changed or unknown checksums require a fresh read. The editor
uses a separate copy so refreshes never replace unsaved edits. Requests
include the corresponding resource key when present. Invalid documents fail
before editing. Video failure leaves annotations usable with a retry action.
Playback uses a temporary object URL shared across View, editor and Cut mode.
Leaving the page or losing the grant releases it. Opening performs no file save.

## Changing videos, deleting and retiming

Save any dirty edits first. In the Drive editor, **Add video** or **Change video**
opens a dialog with **Upload video**, **Browse Drive** (Google Picker) and the Videos folder. **Detach video** leaves all Cuts
and annotations intact. Confirming saves this document immediately. Check edit
rights and the current revision before uploading and again before the document
write. Existing videos stay in place. Failed changes retain the previous
reference on screen. Check Drive after a lost acknowledgement or an upload
followed by a failed document write. A private video may remain for reuse.
An unavailable video retains its reference with retry, Picker authorization
and **Request access in Drive** as the primary action. A video failure alone
does not offer Reconnect.

**More → Clear all Cuts** in either editor asks before clearing start times.
Cut mode retimes the existing Segments in order, including undo and skip.
Save changes explicitly for Drive. Local persistence works as before.

**More → Delete Breakdown** moves only that document to trash after confirmation,
a revision check and live edit and trash checks. After a confirmed deletion,
replacement or detachment, check the old video's ownership, trash capability,
video type, size and checksum. Read every visible workspace folder and known
document, including external selections. Incomplete or failed reads stop cleanup.
A remaining reference suppresses the prompt. **Keep video** is the default.
**Move to trash** repeats the search and checks video identity, revision and
rights. Report failures separately from the completed edit. A confirmed trash
retires its upload reservation.

Drive visibility is partial. Hidden or external references and concurrent writes
after the final check can still be affected (unfiled). Exported Breakdown files
and Local Breakdowns imported from them are never scanned. An export can be
imported on any device, so scanning only this browser's storage would suggest
certainty the app cannot have. The prompt names exported files instead. Verify with disposable
files before relying on cleanup. The scan cost grows with workspace size.

[Library tests](../../src/lib/__tests__/driveLibrary.test.ts) cover moves, shared
references, edits, permissions, incomplete results and failed trash.
[Browser tests](../../e2e/library.spec.ts) cover both editors, attachment,
upload, retiming, detachment, deletion and explicit trash decisions.

## Limits and checks

- One PUT per upload and full-file hashing and downloads. Large-file memory,
  mobile devices and persistent playback caching belong to
  [#7](https://github.com/alexfeigin/dance-breakdown/issues/7).
- Reservations end on reload. Check Drive after uncertain completion before
  restarting. Two simultaneous independent saves can race. Edits are manual,
  last save wins, and unsaved remote edits do not survive tab closure.
  Durable recovery is [#6](https://github.com/alexfeigin/dance-breakdown/issues/6).
- Automatic checksum reuse searches direct children of Videos. Select nested
  videos explicitly. No permission is granted on replacement. Offering to
  share a replacement with existing recipients remains with [#8](https://github.com/alexfeigin/dance-breakdown/issues/8).
  A concurrent external permission change after a folder check remains possible
  (unfiled). Verify effective access in Drive after a concurrent change.

[Document tests](../../src/lib/__tests__/driveDocuments.test.ts) cover identity,
retry, damaged files, separate capabilities, resource keys and account isolation.
[Reconnect tests](../../e2e/drive.spec.ts) cover expiry with and without edits.
[Browser tests](../../e2e/documents.spec.ts) run single exports through fresh
Chromium contexts with fake Drive at narrow and desktop widths. They exercise
immediate read-only display during delayed metadata and JSON responses,
playback using a six-second synthetic WebM test pattern, editing, read-only
access, modal cancellation and a held acknowledgement during a local edit followed by a second save.
[Library tests](../../e2e/library.spec.ts) check that a video 404 leaves the notes
and access link visible without Reconnect.
For live checks use disposable files and [Drive setup](../drive-setup.md).
