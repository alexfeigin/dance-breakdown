---
name: dance-breakdown-review-passes
description: How reviews of this repo's PRs converge across passes, for reviewers and for implementers answering them. Use when reviewing a PR or branch, running a code review, responding to findings, or deciding whether another pass is needed.
---

# Review passes

#10 took three review passes. Lessons from them:

- **Review the head commit.** A local checkout may be on another branch, or
  hold uncommitted files the PR lacks. A disposable checkout of the PR's head
  avoids both. Code review tools that diff the working tree against a fixed
  point, such as the optional `code-review` skill, need to run inside such a
  checkout. Name the commit you read, so the review can be checked later.
- **References must resolve at that commit.** Use file lines or permalinks at
  the reviewed commit. Positions in diff output had to be found again by hand.
- **A finding can be followed from the pass that raised it to the pass that
  closes it.** In #10, numbering changed every pass and fixes were described in
  prose, so each pass rebuilt the earlier findings' fate from scratch.
- **Reproduced bugs are the most actionable findings.** #10's best finding came
  with a failing test and the observed output.
- **Suggestions can create the next bugs.** In pass 1, a sound suggestion split
  one session lifetime into two, and both later bugs came from that split. A
  suggestion that changes asynchronous state or ownership comes with its
  contract change ([`docs/contracts/`](../../../docs/contracts/)) and is reviewed
  against it.
- **Keep the Standards and Spec axes separate.** They caught different things.
  Standards means [`CODING_STANDARDS.md`](../../../CODING_STANDARDS.md) and the
  glossary. Spec means the ticket. The valuable Standards findings were domain
  vocabulary, and generic smells were mostly low-value judgement calls.
- **CI holds the check results.** Cite the PR's `Verify` run rather than
  re-running the suites by hand. Spend effort on what CI cannot see.
- **End each pass with a verdict that separates blocking from optional.**
  Blocking means the PR falls short of
  [`docs/agents/bar.md`](../../../docs/agents/bar.md) or of the spec. Optional
  polish alone doesn't call for another round. Deferred work links to an issue,
  or says it is unfiled.
- **Carry state forward, not history.** The implementer's handoff names the
  open findings and the areas of risk. The next brief can then start from
  those instead of re-reading every earlier pass.
