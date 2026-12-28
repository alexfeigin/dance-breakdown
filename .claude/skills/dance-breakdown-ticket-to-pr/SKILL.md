---
name: dance-breakdown-ticket-to-pr
description: What this repo expects between picking up a tracker ticket and a reviewed PR. Use when starting work on a GitHub issue, choosing a branch or PR base, handing off to a reviewer, or writing a PR body.
---

# Ticket to PR

- **Tracker**: [`docs/agents/issue-tracker.md`](../../../docs/agents/issue-tracker.md).
  Parents such as #1 carry requirements that apply to every ticket under them.
- **The impl agent owns the [test design](../../../docs/testing.md#test-design).**
  Before changing behaviour, check the ticket's **Tests** section against the existing suite.
  If the design is missing, post it on the ticket. Explain changes to it in the PR, and
  [sort your scaffolding](../../../docs/testing.md#scaffolding-and-the-suite) before handoff.
- **The base branch isn't `master`** until the release. PRs merge into `drive-key-setup`.
- **The local tree is not the PR.** It can hold the owner's own files, such as `.env*.local`.
  Leave them as they are, and take evidence from a clean worktree.
- **Google credentials are never needed for tests.** Live Drive checks follow
  [`docs/drive-setup.md`](../../../docs/drive-setup.md). They are manual and
  stay out of the test suites.
- **Risky behaviour**: see the `dance-breakdown-failure-modes` skill.
- **Name what you are unsure of** in the handoff, such as "account isolation during
  cancellation and expiry". Reviews find more where they know to look.
- **One-call answers** (base branch, head checkout, running the checks):
  [`docs/agents/shortcuts.md`](../../../docs/agents/shortcuts.md).
- **Done** means [`docs/agents/bar.md`](../../../docs/agents/bar.md).
  Review follow-ups: the `dance-breakdown-review-passes` skill.
