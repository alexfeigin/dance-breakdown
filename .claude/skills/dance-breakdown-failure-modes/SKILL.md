---
name: dance-breakdown-failure-modes
description: Where this app's bugs come from and how they hide from tests. Use before changing or testing behaviour that touches browser storage, Google sign-in or Drive, permissions, caching or asynchronous UI state.
---

# Failure modes

#10 passed its tests and build at every revision, yet each review still found
real bugs. They lived in **combinations**, such as recovery during a storage
failure, or a failed account switch followed by an expiry. They also lived in
what should have **disappeared or never been written**: a stale message
displayed beside the right one, or a write after a failed read. Testing one
behaviour at a time missed them all. An assertion that a message *contained*
"expired" passed while a second, stale error was shown beside it. Assert the
whole visible or stored state.

## Risk areas from #3/#10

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

Combine them: each area crossed with a failure in another is where #10's
first pass fell short.

## Where behaviour and tests live

- [`docs/contracts/`](../../../docs/contracts/) states the desired behaviour,
  current limitations and covering tests for local persistence, the Drive
  session and the Drive Workspace. Change the contract and its tests together
  with the code.
- Permutations belong in Vitest. Use `FakeDrive`
  (`src/lib/__tests__/fakeDrive.ts`), the mocked `idb-keyval` in
  `localStore.test.ts`, and fake timers.
- Visible workflows belong in Playwright (`e2e/`). `e2e/fakeGoogle.ts`
  replaces Google sign-in and the Drive API at the network boundary, and any
  request that leaves the machine fails the test.
- Live Google, real sharing and mobile Safari remain manual checks (see
  [`docs/drive-setup.md`](../../../docs/drive-setup.md)). Report them as
  verified or as a gap.

The bar for what must end tested or stated is
[`docs/agents/bar.md`](../../../docs/agents/bar.md).
