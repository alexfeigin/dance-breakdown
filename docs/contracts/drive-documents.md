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
  A missing recording requires reselection. A recording is never detached as
  a way to continue a failed save.
- Before creating files, check that the target folder is owned and private.
  No permission, share, trash or source-file operations are issued.
  Checksum matching can reuse a downloadable owned recording in Videos.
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
and recording each require their own metadata and download access. A
[cached preview](drive-workspace.md#drive-cards) from this grant is immediately
readable during the access check. This means a revoked document can briefly
remain visible until Drive replies. Failed checks hide the snapshot. Editing
and video download wait for confirmation. Matching SHA-256 skips the second
JSON download. Changed or unknown checksums require a fresh read. The editor
uses a separate copy so refreshes never replace unsaved edits. Requests
include the corresponding resource key when present. Invalid documents fail
before editing. Video failure leaves annotations usable with a retry action.
Playback uses a temporary object URL shared across View, editor and Cut mode.
Leaving the page or losing the grant releases it. Opening performs no file save.

## Limits and checks

- One PUT per upload and full-file hashing and downloads. Large-file memory,
  mobile devices and persistent playback caching belong to
  [#7](https://github.com/alexfeigin/dance-breakdown/issues/7).
- Reservations end on reload. Check Drive after uncertain completion before
  restarting. Two simultaneous independent saves can race. Edits are manual,
  last save wins, and unsaved remote edits do not survive tab closure.
  Durable recovery is [#6](https://github.com/alexfeigin/dance-breakdown/issues/6).
- Reuse by content looks only in Videos. Browsing, relinking and replacement
  belong to [#5](https://github.com/alexfeigin/dance-breakdown/issues/5).
  Sharing and Picker are [#8](https://github.com/alexfeigin/dance-breakdown/issues/8).
  A concurrent external permission change after a folder check remains possible
  (unfiled). Verify effective access in Drive after a concurrent change.

[Document tests](../../src/lib/__tests__/driveDocuments.test.ts) cover identity,
retry, damaged files, separate capabilities, resource keys and account isolation.
[Reconnect tests](../../e2e/drive.spec.ts) cover expiry with and without edits.
[Browser tests](../../e2e/documents.spec.ts) run single exports through fresh
Chromium contexts with fake Drive at narrow and desktop widths. They exercise
playback using a six-second synthetic WebM test pattern, editing, read-only
access, modal cancellation and a held acknowledgement during a local edit followed by a second save.
For live checks use disposable files and [Drive setup](../drive-setup.md).
