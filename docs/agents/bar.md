# The bar for a PR

The implementer aims for this bar and the reviewer judges against it.
A PR that falls short has a blocking finding. Anything above it is optional.

- **Tests follow their design.** The PR has the tests that its [test design](../testing.md#test-design)
  calls for, and says where it departed from it. These block:
  - a new or changed outcome, or a bug that reached the user, without its test
  - a test that doesn't check the outcome it is named for, shown by breaking the app
  - a level 1 outcome that the PR touches and the [flow map](../testing.md#flows) lacks, even an old one
  - a check of a level 1 outcome that the PR removed or weakened without saying why
  - a test that protects no outcome, such as leftover scaffolding

  One more variant or an unlikely combination doesn't block.
- **Level 1 tests were seen failing.** For each new or changed level 1 outcome, the PR says
  how the app was [broken on purpose](../testing.md#a-test-that-can-fail) and which test failed.
- **A risk that can't be tested is stated.** If no test can protect a level 1 outcome, or a recovery
  path, the PR says so as an uncertainty, with a way to check it. That replaces the test.
- **The whole ticket is delivered.** Only the owner can move part of it out:
  [One deliverable per issue](issue-tracker.md#one-deliverable-per-issue).
- **Acceptance criteria end with evidence**: a test, a command result or an observed behaviour,
  from a clean checkout of the head commit, such as a worktree. If something is built but can't be checked, state the gap and the reason.
- **Phone checks wait for the MVP pass.** Physical iPhone and Android checks
  for #1 happen in one pass when the MVP is nearly ready. Until then, a missing
  device measurement is a stated gap, not a blocker. Reviews check instead that
  the code follows mobile practice: bounded memory, streaming over buffering,
  and recovery after backgrounding.
- **The checks pass locally.** `npm run verify` and `npm run coverage` pass on the head commit, and
  the PR says so. `coverage` runs both suites, so `npm run test:browser` isn't needed as well.
- **No external CI for now.** The owner turned off the GitHub `Verify` workflow on
  23 December 2026, because it repeated the local checks and slowed development. Don't
  wait for it, require it or turn it back on unless the owner asks.
- **Contracts match the code.** A behaviour change updates its contract in
  [`docs/contracts/`](../contracts/), and the flow map if an outcome changed.
- **Findings outside the ticket become issues.** Use an open issue that already
  covers it, otherwise a new `needs-triage` one. A note left only in a PR comment
  is lost once the PR closes. The owner triages filed issues on their own
  schedule, so mention a filing once and don't raise it again in status or merge
  summaries.
