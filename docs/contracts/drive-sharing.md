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
The button names the scope. When video sharing is unavailable the only
invitation offered is explicitly for the Breakdown alone. New grants suppress
notification email. Send the copied link separately.

The document goes first. A failed or uncertain first grant stops the operation.
If only the video fails, the document grant stands. Retry reads both grant
lists and skips sufficient direct rights. The app matches the supplied email
case-insensitively and recognizes common consumer Gmail variants. Other aliases,
hidden addresses and indirect group membership may be indistinguishable.
Use the primary address and check Drive for indirect access. A concurrent
change between the final read and write remains possible.

Owners can change an individual role or remove a grant on one file. Inherited
access may still apply. Changing the recording offers a Viewer grant to each
visible individual recipient who lacks a matching video grant. Closing the
dialog makes no new grants. Closing during a request cannot undo a write
Drive already received. Reopen sharing to check the result.

## Open a link

Links retain the static site path and use the existing hash route with a
document ID and optional resource key. No OAuth or API credentials travel
in the link. Each Drive request uses the corresponding file's key. Sign-in
is required in the app. Signed-out visitors can try Drive directly. Public
app reads remain unverified in [#8](https://github.com/alexfeigin/dance-breakdown/issues/8).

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
the parent and item permissions by recipient ID before moving. Check the
item again after the move and restore lost roles individually without email.
Preserve link discovery settings. Report failures and skip grants whose
conditions cannot be reproduced, including expiring grants. A move and its
permission writes are separate operations. Review Drive if interrupted.

[Unit checks](../../src/lib/__tests__/driveSharing.test.ts) cover pagination,
role preservation, independent revocation, partial success, uncertain responses,
aborts and moves. [Picker checks](../../src/lib/__tests__/googlePicker.test.ts)
cover cancellation and stale callbacks. [Browser checks](../../e2e/sharing.spec.ts)
exercise links, delayed discovery, replacement, retry and revoked cards.
See the [live walkthrough](../drive-probe.md#sharing-walkthrough--2026-12-22).
