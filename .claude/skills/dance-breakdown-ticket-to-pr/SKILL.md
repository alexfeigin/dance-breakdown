---
name: dance-breakdown-ticket-to-pr
description: What this repo expects between picking up a tracker ticket and a reviewed PR. Use when starting work on a GitHub issue, choosing a branch or PR base, handing off to a reviewer, or writing a PR body.
---

# Ticket to PR

- **Tracker**: [`docs/agents/issue-tracker.md`](../../../docs/agents/issue-tracker.md).
  Parents such as #1 carry requirements that apply to every ticket under them.
- **The test design comes before the code.** It is in the ticket's **Tests** section
  ([what it holds](../../../docs/testing.md#test-design)). If a ticket that changes behaviour has none, post one
  as a comment on the ticket before you start. If the work shows that the design was wrong, change it and say so in the PR. Before the handoff, [sort your scaffolding](../../../docs/testing.md#scaffolding-and-the-suite).
- **The base branch may not be `master`.** During the Drive MVP, `master`
  lagged behind the `drive-key-setup` integration branch that #10 targeted.
- **The local tree is not the PR.** It can hold the owner's own files, such as `.env*.local`.
  Leave them as they are, and take evidence from a clean worktree.
- **Google credentials are never needed for tests.** Live Drive checks follow
  [`docs/drive-setup.md`](../../../docs/drive-setup.md). They are manual and
  stay out of the test suites.
- **Risky behaviour**: see the `dance-breakdown-failure-modes` skill.
- **Naming your uncertainty pays off.** #10's later review passes found more
  because the handoff named its uncertain areas: "account isolation during
  cancellation and expiry" and "writes after failed reads". Pass one had to
  find them unaided.
  ([handoff one](https://github.com/alexfeigin/dance-breakdown/pull/10#issuecomment-7907365330),
  [handoff two](https://github.com/alexfeigin/dance-breakdown/pull/10#issuecomment-7907743784))
- **One-call answers** (base branch, head checkout, running the checks):
  [`docs/agents/shortcuts.md`](../../../docs/agents/shortcuts.md).
- **Done** means [`docs/agents/bar.md`](../../../docs/agents/bar.md).
  Review follow-ups: the `dance-breakdown-review-passes` skill.
