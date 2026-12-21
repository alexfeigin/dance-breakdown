# Drive Workspace

Finding or creating the Drive Workspace folders for an account. Code:
`discoverWorkspace` and the Drive adapter in [`lib/drive.ts`](../../src/lib/drive.ts).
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

The Breakdowns list shows each live child of the top-level Breakdowns
folder. JSON and .breakdown files get a clickable filename immediately.
Up to four previews load in parallel. Each checks current metadata and
reads the document, keeping the original list order. Failure leaves a
clickable filename. Folder and other file cards show only a name and icon.
No preview loads the referenced video or writes to Drive or browser storage.

Previews live only in the mounted list. Leaving, switching accounts or
losing the grant cancels the queue and drops late responses. Opening a card
[reads the document again](drive-documents.md) for current access and content.
Nested browsing belongs to [#5](https://github.com/alexfeigin/dance-breakdown/issues/5).
The [folder browsing handoff](https://github.com/alexfeigin/dance-breakdown/issues/5#issuecomment-7912256465)
records recursive prefetch as an optional optimization for that view.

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

[`drive.test.ts`](../../src/lib/__tests__/drive.test.ts) tests discovery
through `discoverWorkspace` and status mapping through `googleDrive`. Test
names describe the scenario, so search them for words such as `cached`,
`ambiguous` or `incomplete`.

[Browser tests](../../e2e/drive.spec.ts) cover progressive cards, a damaged
document, a slow sibling, a folder, no video request and account switching.
