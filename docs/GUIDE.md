# Guide: your first ten minutes with repochurn

You need [Node.js](https://nodejs.org) 22.12 or newer and git. Nothing else: no account, no token, no setup.

## 1. Look at your repository

Open a terminal in any git repository and run:

```bash
npx repochurn-cli
```

Start with the **HOTSPOTS** table. These files change often and are big.

| Column | Meaning |
|---|---|
| heat | Changes combined with size. The hottest file in your repository is always 100. |
| changes | Commits that touched the file in the last 12 months |
| fixes | How many of those look like bug fixes, judging by the commit message |
| people | How many people changed it |

**What to do with it:** pick the top one or two files. Give them better tests, split them up, or review changes to them more carefully. Don't try to fix the whole list.

The next examples use the short command. Install it once with:

```bash
npm install --global repochurn-cli
```

## 2. Understand one file

```console
$ repochurn explain lib/reply.js

  lib/reply.js
  #2 of 48 source files · 1,041 lines · last changed 11d ago

  HISTORY  since 31 Dec 2025
  33 changes, 18 bug fixes, +359 -119

  WHO KNOWS IT
   36%  Matteo Collina 12 changes
    9%  Manuel Spigolon 3 changes
```

This is useful before you change code you don't know: you see who to ask, which files usually change with it, and what happened recently.

## 3. Check your branch before you merge

```bash
repochurn check
```

It compares your work with the main branch and tells you about files you may have forgotten, risky files, and who could review.

A warning is a question, not a mistake. "Maybe forgotten" means "these files usually change together, is it right that only one did?" Often the answer is yes.

## 4. Share the picture

```bash
repochurn report --open
```

This writes `repochurn-report.html`, a single file you can send to your team. It contains file names and people's names, so treat it like the code itself.

## 5. Make it automatic

- **On pull requests:** copy the [workflow from the README](https://github.com/mkamrul9/repochurn-cli#on-every-pull-request) to `.github/workflows/repochurn.yml`. Leave out `fail-on` at first, so it only comments.
- **Before each commit:** run `repochurn check --staged --fail-on high` in your pre-commit hook.
- **In scripts:** `repochurn --format json` prints data. Exit code 0 means fine, 1 means the `--fail-on` level was reached, and 2 means an error.

## Recipes

| I want to | Command |
|---|---|
| Find what to refactor first | `repochurn --top 5` |
| Look at one part of a monorepo | `repochurn packages/web` |
| Look at the last three months | `repochurn --since 3mo` |
| Look at a project before depending on it | `repochurn owner/repo` |
| Open the list in a spreadsheet | `repochurn --top 0 -o hotspots.csv` |
| Paste a summary in an issue | `repochurn --format md` |
| Compare two projects | `repochurn compare expressjs/express fastify/fastify` |
| See if the ranking works on my code | `repochurn backtest` |

## Troubleshooting

**"... is not a git repository"**: go to your project folder first, or name a GitHub repository such as `expressjs/express`.

**Few or no results**: the repository may be quiet. Look further back with `--since 3y`.

**CI finds nothing**: CI usually downloads only the last commit. Set `fetch-depth: 0` on `actions/checkout`.

**Generated files at the top**: leave them out with `--exclude "**/*.gen.ts"`, or put `exclude` in [`.repochurnrc`](https://github.com/mkamrul9/repochurn-cli#configuration).

**The number of fixes looks too low**: they are found through words such as "fix" and "bug" in commit messages. Other wording is missed.

Something else? [Open an issue](https://github.com/mkamrul9/repochurn-cli/issues).
