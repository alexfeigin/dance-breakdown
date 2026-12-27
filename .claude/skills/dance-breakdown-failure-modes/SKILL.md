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

Use this list to look for bugs, with as much scaffolding as you like. What gets committed is in the
[test design](../../../docs/testing.md#test-design).

## Map

- **Behaviour**: [`docs/contracts/`](../../../docs/contracts/) states the
  desired behaviour and current limitations, and links to the flows that test it.
- **Fakes for unit tests**, in `src/lib/__tests__/`:
  - `fakeDrive.ts`: one Drive per account, with page size, write denial,
    incomplete listings and per-file errors. The browser tests use it too.
  - `fakeKv.ts` and `fakeViews.ts`: the local database and the Drive view database, in memory.
  - `fakeLocks.ts`: Web Locks and BroadcastChannel, shared by several tabs.
  - Vitest fake timers handle grant expiry.
- **Helpers for browser tests**, each described where it is defined:
  - `e2e/fixtures.ts`: a second person, device or tab, what the browser has stored, and finding things on the page
  - `e2e/fakeGoogle.ts`: people with a Drive, their rights, sign-in, Picker, late answers, no network and failed saves
  - `e2e/fakeYouTube.ts`: a YouTube player that follows Playwright's `page.clock`
- **Pitfall:** the e2e build has a placeholder client ID, so a page loads
  Google's real sign-in script unless the fake is installed. Lint requires
  specs to import `test` from `e2e/fixtures.ts`.
- **Manual only**: live Google, real sharing and mobile Safari (see
  [`docs/drive-setup.md`](../../../docs/drive-setup.md)).
