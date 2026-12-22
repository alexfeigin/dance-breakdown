# Sharing Drive Breakdowns

[Issue #8](https://github.com/alexfeigin/dance-breakdown/issues/8) covers
individual invitations through Drive. No recipient list goes into a Breakdown.
The app uses the permissions API for the paired operation because the document
and video have separate roles and can fail independently. Open either file
in Drive for other audiences and advanced permission settings.

## Share and manage access

**Share** works on a saved revision. The dialog reads live capabilities and
all pages of permissions. It checks the files again before writing. Share the
Breakdown as Viewer or Editor and optionally include its video as Viewer.
**Include video** starts checked for the original shareable recording.
Clearing it leaves video access unchanged. If Drive cannot share the linked
video, a warning appears and the button reads **Share without video**. New grants suppress
notification email. Send the copied link separately. If Drive rejects a silent
invitation because the address has no Google Account, use a Google Account
address or enable **Notify people** in Drive. The app never enables email
automatically. A rejected invitation is distinct from a lost response.

**Refresh** reads the current saved Breakdown and its linked video.
A changed video starts unchecked. Refreshing permissions leaves any editor
draft alone. Closing the dialog resumes the document refresh.

The document goes first. A failed or uncertain first grant stops the operation.
If a new document grant is missing from the next listing, check again once.
If still missing, skip the video and tell the sender it was never attempted.
If only the video fails, the document grant stands. Retry reads both grant
lists and skips sufficient direct rights. The app matches the supplied email
case-insensitively and recognizes common consumer Gmail variants. Other aliases,
hidden addresses and indirect group membership may be indistinguishable.
Use the primary address and check Drive for indirect access. A concurrent
change between the final read and write remains possible.

Owners select a recipient’s role on the relevant file to see its actions.
Only one row expands at a time. Refreshing access closes the controls.
Owners can change a document role or remove a grant on either file. The app
can reduce video Editor to Viewer but never offers to promote a video Viewer.
Grants identified as inherited only are managed in Drive. Inherited access
may still apply after removing a direct grant. Changing the recording offers a Viewer grant to each
visible individual recipient who lacks a matching video grant. Closing the
dialog makes no new grants. Closing during a request cannot undo a write
Drive already received. Reopen sharing to check the result.

## Open a link

Links retain the static site path and use the existing hash route with a
document ID and optional resource key. No OAuth or API credentials travel
in the link. Each Drive request uses the corresponding file's key. Sign-in
is required in the app. Signed-out visitors can try Drive directly. Live public
app reads and key-required links await [#28](https://github.com/alexfeigin/dance-breakdown/issues/28).

A 404 can mean missing app authorization, missing access or a missing file.
Offer a targeted Picker, general browsing, retry and a direct Drive link.
Both Picker paths check the selected ID. Authorization is separate per file.
Open in View mode and retain annotations and Cuts if the video fails.
[Video cache checks](drive-documents.md) still apply on every open.

## Shared library and moves

For [#17](https://github.com/alexfeigin/dance-breakdown/issues/17) the
Workspace remembers the ID and optional key of successfully opened unowned
Breakdowns in this account's IndexedDB view. Disconnect clears that cache.
The Breakdowns root checks these references with up to three parallel reads
before showing their cards. Opening checks again. Refresh retries missing
cards. Forget removes the browser reference, Recent entry and preview.
Known shared references participate in video cleanup until forgotten.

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

[Unit checks](../../src/lib/__tests__/driveSharing.test.ts) cover pagination,
role preservation, independent revocation, partial success, uncertain responses,
rejected invitations, aborts and moves with delayed permission reads. [Picker checks](../../src/lib/__tests__/googlePicker.test.ts)
cover cancellation and stale callbacks. [Browser checks](../../e2e/sharing.spec.ts)
exercise links, delayed discovery, replacement, dialog refresh after a remote
edit, retry, revoked cards and account switches with delayed shared reads.
See the [live walkthrough](../drive-probe.md#sharing-walkthrough--2026-12-22).
