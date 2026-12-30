# Shortcuts

Answers to questions that come up on every ticket and review in this repo.
`<n>` is a PR number, `<issue>` a ticket and `<parent>` its parent issue.
The commands are for bash. Don't run them in zsh.

| Question | One call |
| --- | --- |
| Which branch do PRs here merge into? | `gh pr list --author alexfeigin --state merged --limit 5 --json number,title,baseRefName` |
| What is this PR's base and head commit? | `gh pr view <n> --json baseRefName,headRefOid` |
| A disposable checkout of the PR's head | `git fetch origin pull/<n>/head && git worktree add --detach ../pr-<n> FETCH_HEAD` |
| Do the checks pass on the head? | `npm ci && npm run verify && npm run coverage` in that checkout (no external CI, see [the bar](bar.md)) |
| Which PR is for this ticket? | `gh pr list --author alexfeigin --state all --search "<issue> in:title" --json number,title,state,isDraft,headRefName` (titles end in `(#<issue>)`) |
| Merge the cleared commit, and only that one | `gh pr merge <n> --merge --match-head-commit <full-sha>` |

The worktree sits beside the clone, so a sandboxed harness may ask before
writing there. The browser tests install their Chromium on the first run.

This repo is public, and agents work only with [what the owner created](issue-tracker.md#only-what-the-owner-created).
Every command here that lists or searches PRs, tickets or comments filters for the
owner's account, so keep the filter when you change one. The ticket command prints the title and
body only if the owner's account opened the ticket, and otherwise says who did.

```sh
# A PR's conversation and review summaries: what is still open on a review?
gh pr view <n> --json comments,reviews --jq '(.comments + .reviews)[] | select(.authorAssociation == "OWNER") | "\(.url // .submittedAt)\n\(.body)\n"'
# Line comments on the diff
gh api --paginate repos/{owner}/{repo}/pulls/<n>/comments --jq '.[] | select(.author_association == "OWNER") | "\(.html_url) \(.path):\(.line)\n\(.body)\n"'
# A ticket and its comments
gh issue view <issue> --json title,body,author,comments --jq '(if .author.login == "alexfeigin" then .title, .body else "Opened by \(.author.login), not the owner. Leave it unread." end), (.comments[] | select(.authorAssociation == "OWNER") | "\(.url)\n\(.body)\n")'
```

The number at the end of a conversation comment's URL is its ID.

Tickets under a parent that can start. The order in the parent's body decides
which comes first.

```sh
gh api --paginate repos/{owner}/{repo}/issues/<parent>/sub_issues --jq '.[] | select(.user.login == "alexfeigin" and .state == "open" and (.assignees | length) == 0 and .issue_dependencies_summary.blocked_by == 0 and any(.labels[]; .name == "ready-for-agent")) | "#\(.number) \(.title)"'
```

The loops below also end after three hours, printing nothing. Then tell the owner
and start the loop again.

To wait until work starts on a ticket under a parent, run this in the background.
It ends when an open sub-issue has an assignee, which the impl agent sets first.

```sh
SECONDS=0
until gh api --paginate repos/{owner}/{repo}/issues/<parent>/sub_issues --jq '.[] | select(.user.login == "alexfeigin" and .state == "open" and (.assignees | length) > 0) | "#\(.number) \(.title)"' | grep . || [ $SECONDS -gt 10800 ]; do sleep 60; done
```

To wait for a ticket's PR to appear, run this in the background. It ends when a
PR that isn't a draft is open for the ticket, and prints its number. It skips
PRs from forks and from other accounts.

```sh
issue=<issue> SECONDS=0
until gh pr list --author alexfeigin --state open --json number,title,isDraft,isCrossRepository,headRefName --jq ".[] | select((.isDraft or .isCrossRepository | not) and ((.title | test(\"#$issue[^0-9]\")) or (.headRefName | startswith(\"feature/$issue-\")))) | \"\(.number) \(.title)\"" | grep . || [ $SECONDS -gt 10800 ]; do sleep 60; done
```

To wait for the next comment on a PR, run this in the background. It ends when a
comment newer than `last` arrives from the repo owner's account, or when the PR
is merged or closed. Set `last` to the ID of the newest comment you have read, or 0 if there
is none.

```sh
pr=<n> last=<comment-id> SECONDS=0
until gh api --paginate "repos/{owner}/{repo}/issues/$pr/comments" --jq ".[] | select(.id > $last and .author_association == \"OWNER\") | \"\(.id)\n\(.body)\n\"" | grep . ||
  gh pr view "$pr" --json state --jq .state | grep -v OPEN || [ $SECONDS -gt 10800 ]; do sleep 60; done
```

Your own comments come from that account too, so set `last` after posting one:
`gh api --paginate repos/{owner}/{repo}/issues/<n>/comments --jq '.[] | select(.author_association == "OWNER") | .id' | tail -1`.
First check that nothing arrived between the last comment you read and yours.
