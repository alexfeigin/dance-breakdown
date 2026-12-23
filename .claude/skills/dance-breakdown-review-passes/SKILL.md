---
name: dance-breakdown-review-passes
description: What made this repo's PR reviews slow or fast to converge, for reviewers and for implementers answering them. Use when reviewing a PR or branch, running a code review, responding to findings, or deciding whether another pass is needed.
---

# Review passes

#10 took three review passes
([1](https://github.com/alexfeigin/dance-breakdown/pull/10#issuecomment-7907121581),
[2](https://github.com/alexfeigin/dance-breakdown/pull/10#issuecomment-7907583395),
[3](https://github.com/alexfeigin/dance-breakdown/pull/10#issuecomment-7907944091)).
The reviewer's retro is on
[#11](https://github.com/alexfeigin/dance-breakdown/issues/11#issuecomment-7908511918).
What the passes ran into:

- **The local checkout wasn't the PR.** It sat on the base branch, with an
  uncommitted copy of the PR's files and extra probe tests. Code review tools
  that diff the working tree, such as the optional `code-review` skill, saw
  that mix. The passes that worked read the head commit in a disposable
  checkout.
- **References drifted.** One track cited positions in diff output, and every
  reference had to be found again by hand. References to file lines at a named
  commit stayed checkable.
- **Findings got lost between passes.** Numbering changed every pass, and
  fixes were described in prose. Each pass rebuilt from scratch what had
  happened to the earlier findings.
- **Reproduced bugs were acted on fastest.** The best finding came with a
  failing test and its output. Findings traced by reading code were correct
  but slower to act on.
- **A sound suggestion created the next two bugs** by splitting one lifetime
  into two (see the [Drive session contract](../../../docs/contracts/drive-session.md)).
  It was cheap to check against a written contract, and expensive without one.
- **Standards and Spec findings differed in kind.** The Standards findings
  that mattered were domain vocabulary, and each rename revealed more uses.
  Generic code smells produced mostly low-value judgement calls.
- **Every pass re-ran the suites by hand.** The PR names the commit its local
  results came from, so an unchanged head doesn't need another run.
- **The passes converged once blocking was separated from optional.** Pass 3's
  "nothing further blocking once these two are done" ended the loop. The
  Standards axis can always find another smell. Blocking means short of
  [`docs/agents/bar.md`](../../../docs/agents/bar.md) or of the spec.
- **Briefs re-read the whole history,** at about 75–97k tokens per track, per
  pass. Carrying open findings and risk areas forward would have shrunk them.

Lessons from the #15 review:

- **Owner-requested fixes belong on the PR's branch.** A fix the owner asked
  for during review went onto a stacked branch (#22). When the implementer
  checked out #15's branch, the requested behaviour seemed to vanish. If another
  agent shares the checkout, coordinate before committing there.
- **Out-of-scope findings become issues, not comment text.** The owner called
  notes left only in a PR comment "where good comments go to die". See
  [the bar](../../../docs/agents/bar.md) for where deferrals go.

Lessons from the #27 review:

- **A tested finding needs what was tried.** One finding gave the request,
  response and UI text, but not the steps or the expected result. The owner
  couldn't tell what had been tested or what should change, and expected the
  implementer to have the same trouble. Owner's ask: for each tested finding,
  say straight and short what you tried, what happened and what you expected.
  Skip the prescribed fix. An implementer who sees the case will look for the
  wider problem. Say which findings were traced in code rather than tested.

One-call answers (head checkout, running the checks, review comments):
[`docs/agents/shortcuts.md`](../../../docs/agents/shortcuts.md).
