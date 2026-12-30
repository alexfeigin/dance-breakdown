# Issue tracker: GitHub

Issues and specs for this repo live as GitHub issues. Use the `gh` CLI for all operations.

## Only what the owner created

This repo is public, so anyone can open an issue or a PR, or comment. The project doesn't accept outside work for now
(owner decision). Agents work only with issues, PRs and comments from the owner's account, `alexfeigin`.

- **Filter them out when you list or search**: `--author alexfeigin` with `gh issue list` and `gh pr list`, or
  `.user.login == "alexfeigin"` with `gh api`.
- **If you come across one anyway**, leave it alone. Don't read its text or diff, check out or run its code, review it,
  answer it, label it, close it or merge it. The owner handles it.
- **Check a bare number first.** GitHub shares one number space across issues and PRs, so `#42` may be either, from anyone:
  `gh api repos/{owner}/{repo}/issues/42 --jq 'if .user.login != "alexfeigin" then "not the owner'\''s" elif .pull_request then "PR" else "issue" end'`

## Conventions

- **Create an issue**: `gh issue create --title "..." --body "..."`. Use a heredoc for multi-line bodies.
- **Read an issue**: use the ticket command in [`shortcuts.md`](shortcuts.md), which prints only the owner's comments. For labels: `gh issue view <number> --json labels`.
- **List issues**: `gh issue list --author alexfeigin --state open --json number,title,labels --jq '[.[] | {number, title, labels: [.labels[].name]}]'` with appropriate `--label` and `--state` filters.
- **Make an issue a sub-issue of a parent**: `gh issue create --parent <parent> ...`, or `gh issue edit <parent> --add-sub-issue <child>` afterwards.
- **Blocking**: GitHub's **native issue dependencies**, the canonical, UI-visible representation. Add an edge with `gh issue create --blocked-by <n>,<n> ...` or `gh issue edit <child> --add-blocked-by <blocker>`. A ticket is unblocked when every blocker is closed.
- **Count open blockers**: `gh api repos/<owner>/<repo>/issues/<n> --jq .issue_dependencies_summary.blocked_by` (open blockers only; 0 means startable). `gh issue view <n> --json blockedBy` also lists closed blockers, so filter it: `--jq '[.blockedBy.nodes[] | select(.state == "OPEN")] | length'`.
- **Comment on an issue**: `gh issue comment <number> --body "..."`
- **Apply / remove labels**: `gh issue edit <number> --add-label "..."` / `--remove-label "..."`
- **Close**: post the explanation with `gh issue comment <number> --body "..."`, then `gh issue close <number>`. On an already-closed issue, `gh issue close --comment` drops the comment and still exits 0.

Infer the repo from `git remote -v`; `gh` does this automatically when run inside a clone.

File issues only into the user's own repo. In a fork, `gh` can default to the upstream parent, so before the first `gh issue create` of a session, check the target with `gh repo view --json nameWithOwner` and confirm it with the user if it is not their repo.

## One deliverable per issue

- An issue has one deliverable. It closes only when everything it asks for is delivered.
- **Only the owner can move work out of an issue** (owner decision), before or after work starts. If it holds several deliverables, or part of it can't be delivered, ask.
- **To split**, before the original closes: create an issue under the same parent with the moved requirements, link the two, add the new one to the parent's order if it has one, and remove what moved from the original.
- **Before closing**, check the issue and its comments against what was merged. If anything is missing, it stays open and isn't done.

## Test design in a ticket

A ticket that adds or deliberately changes behaviour has a **Tests** section with its [test design](../testing.md#test-design),
however the ticket was written.

- **It is separate from the acceptance criteria.** A criterion says what must be true for the ticket to be done, and any evidence that
  meets [the bar](bar.md) can prove it. The Tests section says what must not break later. So a criterion
  asks for the behaviour, and "add tests for X" isn't one.
- **Name outcomes, tasks and flows**, not test files or functions, because those move before the work starts.
- **No change in behaviour?** Write "Tests: no outcome changes", for example for a refactoring.
- **When?** Before the ticket gets `ready-for-agent`. A `needs-triage` note about a bug or an idea can do without.

## Triage

Triage covers the owner's issues only, not PRs.
