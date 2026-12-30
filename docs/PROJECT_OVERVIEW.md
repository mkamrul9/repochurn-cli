# How it works

## What each number means

**Changes** are commits that touched a file in the period. Merge commits, bot commits and commits listed in `.git-blame-ignore-revs` don't count. Files keep their history when they are renamed.

**Fixes** are changes whose commit subject mentions a fix, bug, crash, regression or revert. Cosmetic fixes such as "fix typo", and commits typed `docs`, `style`, `chore`, `ci` or `build`, don't count. A project that writes subjects like "update parser" for bug fixes will show too few.

**Heat** is `changes × √lines`, scaled so that the hottest file is 100. Lines are the non-blank lines in the file now. The square root keeps a huge file that rarely changes from outranking a busy one. It is relative to the repository, so don't compare heat between projects.

**Change together** is the share of one file's changes that also changed the other. A pair needs at least 5 shared commits and 50%. Commits that touch more than 30 files are ignored, because mass edits link everything to everything. Pairs with matching names, such as `user.ts` and `user.test.ts`, are marked as expected and hidden in the terminal.

**Bus factor** counts how many people could leave before over half the changed files have nobody who knows them. Someone knows a file when they made at least a quarter of its changes in the period. It only sees the chosen period, so someone who wrote a file years ago does not count.

**AI-assisted** commits are recognised by their author or `Co-authored-by` lines. Tools that leave no trace are missed. The follow-up fix rate is the share of file changes that were followed by a bug fix to the same file within 14 days. It is shown only when both groups have at least 30 file changes. AI-assisted changes often differ in kind and size from others, so a difference does not show that AI caused it.

## How `check` decides

| Finding | When | Level |
|---|---|---|
| Maybe forgotten | A file outside the change was part of at least 60% of a changed file's commits, and at least 5 | medium, or high from 85% and 8 commits |
| Hotspot | A changed file is in the top 5% of source files (at least the top 3) and changed 5 times or more | medium |
| Large change | More than 400 lines of source and test code | medium, or high above 1,000 |
| New to you | One person made 70% or more of the file's changes, and you made none | low |

The overall risk is the highest level found. History stops where your branch starts, so a change is never judged against itself. Changing only a test never asks for the code it covers.

Exit codes: 0 for success, 1 when `--fail-on` is reached, 2 for any error.

## Why this formula

We compared eight ways to rank files on six projects (Django, Vite, Fastify, Gin, Express and Flask), each at three past dates, and counted later bug fixes in the ten files each one picked. For source files, plain change counts, size, and combinations of the two came out close together. Total lines added and deleted did worst in five of the six projects. `changes × √lines` was never far from the best, and it is easy to explain. Run `repochurn backtest` to see how it does on your repository.

## Code layout

```
src/cli.ts            commands and options
src/index.ts          what "import 'repochurn-cli'" offers
src/load.ts           opens a target, reads its history, builds the report
src/check.ts          branch check and reviewer suggestions
src/explain.ts        history of one file
src/backtest.ts       tests the ranking against the past
src/git/              runs git, parses its output, clones remote repositories
src/core/             the analysis itself, without any input or output
src/render/           terminal, Markdown, CSV, JSON and HTML output
assets/report.html    template of the HTML report
action.yml, scripts/  the GitHub Action
```

Git runs without a shell, and refs and paths are passed so that they cannot be read as options. Text from a repository is treated as untrusted: control characters are removed in the terminal, and Markdown and HTML output is escaped.
