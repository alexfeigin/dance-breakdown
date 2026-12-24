---
name: dance-breakdown-failure-modes
description: Where this app's bugs come from and how they hide from tests. Use before changing or testing behaviour that touches browser storage, Google sign-in or Drive, permissions, caching or asynchronous UI state.
---

# Failure modes

#10 passed its tests and build at every revision, yet each review still found
real bugs. They lived in **combinations**, such as recovery during a storage
failure, or a failed account switch followed by an expiry. They also lived in
what should have **disappeared or never been written**: a write after a failed
read, or a stale message. An assertion that a message *contained* "expired"
passed while a second, stale error was shown beside it.

## Risk areas from #3/#10

#10's first pass covered most of these one at a time. The bugs that its later
passes found were pairs of them.

- Storage that is fresh, deliberately empty, populated or unreadable.
- A newer Pending Save while IndexedDB is unavailable. Malformed pending data.
  Another tab replacing the Pending Save.
- A reset that half-succeeds.
- Cached Drive folders that are renamed, trashed, deleted or inaccessible.
  Lost access looks like a 404, which is easy to confuse with expiry, quota
  limits and transient failures.
- Pagination and unowned siblings in folder lookups.
- A lost response after a successful create.
- Sign-in requested before Google's scripts are ready. A popup opened after an
  `await` loses the click's activation.
- Account switches that are cancelled or fail while the previous grant
  expires.
- Late responses from a superseded attempt.

## Map

- **Behaviour**: [`docs/contracts/`](../../../docs/contracts/) states the
  desired behaviour, current limitations and covering tests for local
  persistence, the Drive session and the Drive Workspace.
- **Unit-level fakes** run thousands of permutations in seconds:
  - `src/lib/__tests__/fakeDrive.ts`: one Drive per account, with page size,
    write denial, incomplete listings and per-file errors.
  - `fakeKv.ts` and `fakeViews.ts` there: the local database and the Drive view database, in memory.
  - Vitest fake timers handle grant expiry.
- **Browser helpers** for visible workflows at phone and desktop widths:
  - `e2e/fixtures.ts`:
    - `test`: blocks and fails any request that leaves the machine, and
      installs fake sign-in
    - `seedStorage`: legacy IndexedDB data and a Pending Save
    - `breakIndexedDB`
    - `downloadFrom` / `readDownload`
    - `importFile`, `openMenu`, `storedItem`
    - Confirm destructive actions with `page.getByRole('dialog')` and the action button.
  - `e2e/fakeGoogle.ts`:
    - `fakeDriveApi`: the Drive endpoints, backed by `FakeDrive`
    - `account`
    - `answerSignIn`: grant, deny or close
    - `hold`: late responses
  - Playwright's `page.clock` handles expiry.
- **Pitfall:** the e2e build has a placeholder client ID, so a page loads
  Google's real sign-in script unless the fake is installed. Lint requires
  specs to import `test` from `e2e/fixtures.ts`.
- **Manual only**: live Google, real sharing and mobile Safari (see
  [`docs/drive-setup.md`](../../../docs/drive-setup.md)).

What must end tested or stated: [`docs/agents/bar.md`](../../../docs/agents/bar.md).
