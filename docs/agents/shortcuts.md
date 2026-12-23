# Shortcuts

Answers to questions that come up on every ticket and review in this repo.
`<n>` is a PR number.

| Question | One call |
| --- | --- |
| Which branch do PRs here merge into? | `gh pr list --state merged --limit 5 --json number,title,baseRefName` |
| What is this PR's base and head commit? | `gh pr view <n> --json baseRefName,headRefOid` |
| A disposable checkout of the PR's head | `git fetch origin pull/<n>/head && git worktree add --detach ../pr-<n> FETCH_HEAD` |
| Do the checks pass on the head? | `npm ci && npm run verify && npm run test:browser` in that checkout (no external CI, see [the bar](bar.md)) |
| What is still open on a review? | `gh pr view <n> --comments` (conversation and review summaries) |
| Line comments on the diff | `gh api repos/{owner}/{repo}/pulls/<n>/comments` |

The worktree sits beside the clone, so a sandboxed harness may ask before
writing there. In a fresh worktree, `npm ci` comes first.
`npm run test:browser` installs its Chromium on the first run.
