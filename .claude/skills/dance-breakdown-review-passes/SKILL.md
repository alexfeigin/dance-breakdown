---
name: dance-breakdown-review-passes
description: What makes this repo's PR reviews converge, for reviewers and for implementers answering them. Use when reviewing a PR or branch, running a code review, responding to findings, or deciding whether another pass is needed.
---

# Review passes

A finding blocks only if the PR falls short of [the bar](../../../docs/agents/bar.md) or the ticket. Everything else is optional. Say which is which, because
there is always another smell to find, and separating the two is what ends the passes.

**What to look at**

- **The head commit, in a disposable checkout.** The clone can be on another commit or hold the owner's files, and tools that diff the working tree see that mix.
- **The outcome's wording, what its test really checks, and the contract.** A gap between any two is a finding, and green suites, coverage and
  `check:docs` show none of them. Compare with the ticket's [test design](../../../docs/testing.md#test-design), also in later passes:
  missing outcomes, two tests for one, leftover scaffolding, and checks lost when tests were combined.
- **Your own faults.** The author has broken the app in the ways they thought of. For the level 1 outcomes that the PR touches, break it in others, and run both suites against each.
- **Combinations**, listed in the `dance-breakdown-failure-modes` skill.
- **Words.** A renamed term usually has more uses. Generic code smells are mostly not worth a finding.

**What to write**

- **For a tested finding: what you tried, what happened and what you expected**, short enough to repeat. A failing test with its output is best. Leave
  the fix out, so that the implementer looks for the wider problem. Say which findings you only traced in the code.
- **One lost check often means more.** Ask for all of that kind to be checked.
- **Point to file lines at a named commit**, not to positions in a diff.
- **Keep each finding's number through every pass**, with what became of it. The next pass starts from the open ones and the risk areas, not from the whole history.
- **Run the checks once for each head commit**, and name the commit with the result.

**When you answer a review**

- **Check a suggestion against the contract** before following it, also a sound one. Splitting one lifetime into two once caused the next two bugs.
- **A fix the owner asks for during the review goes on the PR's branch.** On another branch it seems to vanish.
