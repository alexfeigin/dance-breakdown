# The bar for a PR

The implementer aims for this bar and the reviewer judges against it.
A PR that falls short has a blocking finding. Anything above it is optional.

- **Tests follow the flow map.** [`docs/testing.md`](../testing.md) lists what the app must
  do for its users, and each outcome there has one test at one level. A PR adds a
  test only for a new outcome, or for a bug that reached the user, and it extends an
  existing test first. The totals there are a limit that only the owner can raise.
- **A missing test blocks only for those two.** A reviewer can't block on a missing
  test for anything else, such as one more variant or an unlikely combination.
- **Risks end tested or stated.** A new risk of data loss, account leakage,
  unasked sharing or deletion, or a blocked recovery path is a level 1 outcome. It goes into the
  flow map with its test, or the PR states it as an uncertainty, with a way to check it.
- **The whole ticket is delivered.** Only the owner can move part of it out:
  [One deliverable per issue](issue-tracker.md#one-deliverable-per-issue).
- **Acceptance criteria end with evidence.** Evidence is a test, a command
  result or an observed behaviour, tied to a commit. It doesn't have to be a new test. If something is
  built but can't be checked, state the gap and the reason.
- **Phone checks wait for the MVP pass.** Physical iPhone and Android checks
  for #1 happen in one pass when the MVP is nearly ready. Until then, a missing
  device measurement is a stated gap, not a blocker. Reviews check instead that
  the code follows mobile practice: bounded memory, streaming over buffering,
  and recovery after backgrounding.
- **Evidence comes from the head.** It describes what the PR contains, as
  a clean checkout of the head commit sees it.
- **The checks pass locally.** `npm run verify` and `npm run test:browser` pass on
  the head commit, and the PR says so. For a clean workspace, use a worktree.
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
