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

## What to test

Use this list to look for bugs while you write and review. It is not a list of
tests to add. [`docs/testing.md`](../../../docs/testing.md) has one test for each
outcome that matters to users, and a limit on their number. Add a test only for a new
outcome or a bug that reached the user, and extend an existing test first.

## Map

- **Behaviour**: [`docs/contracts/`](../../../docs/contracts/) states the
  desired behaviour and current limitations, and links to the flows that test it.
- **Fakes for unit tests**, in `src/lib/__tests__/`:
  - `fakeDrive.ts`: one Drive per account, with page size, write denial,
    incomplete listings and per-file errors. The browser tests use it too.
  - `fakeKv.ts` and `fakeViews.ts`: the local database and the Drive view database, in memory.
  - `fakeLocks.ts`: Web Locks and BroadcastChannel, shared by several tabs.
  - Vitest fake timers handle grant expiry.
- **Helpers for browser tests**:
  - `e2e/fixtures.ts`:
    - `test`: fakes sign-in, and blocks and fails any request that leaves the machine
    - `anotherBrowser`, `anotherTab`: a second person or device, or a second tab
    - `openWith`, `seedStorage`, `breakIndexedDB`: what the browser has stored
    - `tile`, `pattern`, `place`, `choose`, `openMenu`: find and use things on the page
    - `expectSaved`, `expectPatterns`, `downloadFrom` / `readDownload`, `importFile`
  - `e2e/fakeGoogle.ts`:
    - `person`: someone with a Drive, and `useDrive` and `connect` to sign them in
    - `reader`, `editor`: the rights to a file that someone else shared
    - `hold`, `loseConnection`, `refuseSaves`: late answers, no network, failed saves
    - `answerSignIn`: grant, deny or close
    - `installFakePicker`
  - `e2e/fakeYouTube.ts`: a YouTube player that follows Playwright's `page.clock`.
- **Pitfall:** the e2e build has a placeholder client ID, so a page loads
  Google's real sign-in script unless the fake is installed. Lint requires
  specs to import `test` from `e2e/fixtures.ts`.
- **Manual only**: live Google, real sharing and mobile Safari (see
  [`docs/drive-setup.md`](../../../docs/drive-setup.md)).

What a PR must test or state: [`docs/agents/bar.md`](../../../docs/agents/bar.md).
