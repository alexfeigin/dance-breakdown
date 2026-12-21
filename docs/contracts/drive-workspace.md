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
a 404. The app names the connected account and asks before it adopts a unique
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
- The Breakdowns list shows every live child of the folder, including
  non-Breakdown files. Opening documents is
  [#4](https://github.com/alexfeigin/dance-breakdown/issues/4).

## Tests

[`drive.test.ts`](../../src/lib/__tests__/drive.test.ts) covers:
- pagination, renames and account separation
- ambiguity, including across pages
- partial failure and retry
- confirmed recovery of deleted, denied, trashed and transferred folders
- ambiguous replacements
- incomplete listings and transient errors
- status mapping
- unowned same-name folders
- 404s outside folder lookups
