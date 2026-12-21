---
name: dance-breakdown-ticket-to-pr
description: What this repo expects between picking up a tracker ticket and a reviewed PR. Use when starting work on a GitHub issue, choosing a branch or PR base, handing off to a reviewer, or writing a PR body.
---

# Ticket to PR

- **Tracker**: [`docs/agents/issue-tracker.md`](../../../docs/agents/issue-tracker.md).
  A ticket is startable when its GitHub blockers are closed. Parents such as #1
  carry the full requirements, and #2 collects deferred work.
- **The base branch may not be `master`.** During the Drive MVP, `master`
  lagged behind the `drive-key-setup` integration branch that #10 targeted.
  Read the PR base from the parent issue, from open PRs and from the branch
  that recent sibling PRs merged into.
- **What gets reviewed is the pushed head, not your working tree.** In #10,
  the local tree held an uncommitted `probe/`, extra probe tests and ignored
  `.env*.local` files, so a green local run didn't describe the PR. CI runs
  `npm run verify` and `npm run test:browser` on every PR update. For a local
  answer, use a clean checkout of the head. Leave `probe/`, env files and
  installed third-party skills as they are.
- **Google credentials are never needed for tests.** Live Drive checks follow
  [`docs/drive-setup.md`](../../../docs/drive-setup.md). They are manual and
  stay out of CI.
- **Before changing risky behaviour**, use the `dance-breakdown-failure-modes` skill.
- **Hand the reviewer your risk.** #10's later review passes found more because
  the handoff named its uncertain areas: "account isolation during
  cancellation and expiry" and "writes after failed reads". Include what you
  are least sure of, what you verified at which commit, and what remains
  unverified.
- **Done** means [`docs/agents/bar.md`](../../../docs/agents/bar.md).
- **Review follow-ups**: see the `dance-breakdown-review-passes` skill.
