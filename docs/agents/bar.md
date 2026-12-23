# The bar for a PR

The implementer aims for this bar and the reviewer judges against it.
A PR that falls short has a blocking finding. Anything above it is optional.

- **Risks end tested or stated.** Every risk of data loss, account leakage,
  an irreversible side effect or a blocked recovery path is covered by a
  test. Otherwise it is stated as an uncertainty, with a way to check it.
- **Acceptance criteria end with evidence.** Evidence is a test, a command
  result or an observed behaviour, tied to a commit. A criterion without
  evidence has a stated gap and the reason for it.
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
  [`docs/contracts/`](../contracts/), along with the tests the contract lists.
- **Deferred work is findable.** Each deferral links to a tracker issue. That
  is a matching sub-issue of #1 where one exists, otherwise a new
  `needs-triage` issue. A note left only in a PR comment is lost once the PR
  closes. The owner triages filed issues on their own schedule, so mention a
  filing once and don't raise it again in status or merge summaries.
