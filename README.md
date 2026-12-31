# repochurn

[![npm](https://img.shields.io/npm/v/repochurn-cli)](https://www.npmjs.com/package/repochurn-cli)
[![CI](https://github.com/mkamrul9/repochurn-cli/actions/workflows/ci.yml/badge.svg)](https://github.com/mkamrul9/repochurn-cli/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/mkamrul9/repochurn-cli/blob/main/LICENSE)

**Find the files that cost you the most, and what you forgot to change.**

Your git history already knows which files keep breaking, which ones always change together, and who understands them. `repochurn` is a command-line tool that finds code hotspots, code churn, hidden links between files and bus-factor risks in a few seconds.

```bash
npx repochurn-cli
```

Run it inside any git repository. It works offline, in any language, with no account, token or setup. You need Node.js 22.12 or newer and git.

![Report for vitejs/vite: a treemap where the biggest, strongest coloured boxes are the hotspots](https://raw.githubusercontent.com/mkamrul9/repochurn-cli/main/docs/report.png)

| You ask | You run |
|---|---|
| Which files should we refactor or test first? | `npx repochurn-cli` |
| Did I forget a file? Who should review this? | `npx repochurn-cli check` |
| What is the story of this file? | `npx repochurn-cli explain src/app.ts` |
| Can I show this to my team? | `npx repochurn-cli report --open` |

New here? The [guide](https://github.com/mkamrul9/repochurn-cli/blob/main/docs/GUIDE.md) takes ten minutes. To type just `repochurn`, install it once with `npm install --global repochurn-cli`.

## Check a branch before you merge it

```console
$ repochurn check

  Risk: MEDIUM  2 files changed compared with origin/main, 2 lines of code

  ● Maybe forgotten  test/types/fastify.tst.ts
    Not in this change, but 60% of changes to test/types/instance.tst.ts also changed it (9 times).

  ● Hotspot  lib/reply.js
    Ranks 2 of 48 source files: 33 changes since 2025-12-30, 18 of them bug fixes.

  WHO TO ASK FOR REVIEW
  Matteo Collina  29% of recent work on these files: lib/reply.js
  Manuel Spigolon  17% of recent work on these files: lib/reply.js, test/types/instance.tst.ts
```

`check` compares your branch, including uncommitted edits, with the history before it:

- **Maybe forgotten:** files that usually change along with the ones you touched, but are not in this change.
- **Hotspot:** files where changes and bug fixes pile up, so they deserve a closer look.
- **Large change:** more than 400 lines of code.
- **New to you:** files you have never changed that mostly belong to someone else.
- **Reviewers:** who worked on these files most, with newer work counting more.

### On every pull request

```yaml
# .github/workflows/repochurn.yml
name: Repochurn
on: pull_request
permissions:
  contents: read
  pull-requests: write
jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0 # the check needs the history
      - uses: mkamrul9/repochurn-cli@main
        with:
          fail-on: high # optional: medium or high
```

It posts one comment and updates it on every push. Pull requests from forks get the result in the job summary instead, because GitHub gives them a read-only token.

### As a pre-commit hook

```bash
repochurn check --staged --fail-on high
```

## See where the work goes

```console
$ repochurn vitejs/vite --since 1y

  vitejs/vite  main · 30 Dec 2025 to 30 Dec 2026
  1,130 commits · 233 people · 1,456 files changed · +68,406 -35,968

  HOTSPOTS  change often and are big: review, test and simplify these first
  file                                        heat  changes  fixes  lines  people
  packages/…/src/node/plugins/css.ts  ████████ 100       73     37  3,705      33
  packages/vite/src/node/config.ts    ██████░░  71       60     21  2,784      21
  packages/vite/src/node/build.ts     ████░░░░  52       52     20  2,003      20

  The top 10 files are 2% of the source files that changed, but took 23% of changes and 27% of bug-fix changes.
```

The full output also shows files that change together, files that depend on one person, weekly activity, and how often AI-assisted changes needed a follow-up fix compared with the rest.

| Command | What it does |
|---|---|
| `repochurn [target]` | Hotspots, linked files and knowledge risks. The target is a folder, `owner/repo` on GitHub, or a git URL. |
| `repochurn check [base]` | Risk check for the current branch. |
| `repochurn explain <file>` | One file's history: owners, linked files, recent changes. |
| `repochurn report --open` | Interactive page for the browser, in a single file you can share. |
| `repochurn compare <a> <b>` | Two repositories side by side. |
| `repochurn backtest` | Tests the ranking against your own past. |

Common options, all listed by `repochurn <command> --help`:

```bash
repochurn --since 6mo --top 20                # period and list length
repochurn packages/web                        # one folder of a monorepo
repochurn --include "src/**" --exclude docs   # gitignore-style patterns
repochurn -o hotspots.csv                     # also .json, .md and .html
```

## Does the ranking mean anything?

You can test that on your own code. `repochurn backtest` ranks files using only the history up to a past date, then counts where bug fixes landed afterwards. These are the ten top files in six projects, ranked in January 2026 and checked against the rest of the year:

| Project | Later bug-fix changes | The top 10 got | They are this share of source files | And this share of source lines |
|---|--:|--:|--:|--:|
| vite | 735 | **24%** | 0.7% | 23% |
| django | 776 | **12%** | 1.0% | 12% |
| fastify | 125 | **54%** | 14% | 53% |
| gin | 47 | **53%** | 18% | 64% |
| express | 46 | **20%** | 12% | 62% |
| flask | 6 | **100%** | 20% | 69% |

So the top files get far more bug fixes than an average file. Per line of code they are about the same as the rest, and in Express they did better. Flask had too few fixes to say anything. Use the ranking to decide where review, tests and refactoring pay off. Don't read it as a verdict on the code or its authors.

## Configuration

Optional. Put a `.repochurnrc` file in your repository. Command-line options win over it.

```json
{
  "since": "6 months",
  "top": 15,
  "exclude": ["docs", "**/*.gen.ts"],
  "failOn": "high"
}
```

All settings: `since`, `until`, `top`, `format`, `include`, `exclude`, `allFiles`, `includeBots`, `defaultExcludes`, `failOn`.

Lockfiles, build output, vendored, minified and generated files are left out by default, and so are bot commits and commits listed in `.git-blame-ignore-revs`.

## Use it from code

```js
import { analyze, check } from 'repochurn-cli';

const report = await analyze('.', { since: '90d' });
console.log(report.hotspots[0].path);

const { level, findings } = await check('.');
```

## Privacy

Everything runs on your computer. The only network access is `git clone`, when you ask for a remote repository, into a temporary folder that is deleted afterwards.

## More

- [Guide](https://github.com/mkamrul9/repochurn-cli/blob/main/docs/GUIDE.md): first steps, recipes and troubleshooting
- [How it works](https://github.com/mkamrul9/repochurn-cli/blob/main/docs/PROJECT_OVERVIEW.md): formulas, limits and code layout
- [Changelog](https://github.com/mkamrul9/repochurn-cli/blob/main/CHANGELOG.md), including how to upgrade from version 2
- [Contributing](https://github.com/mkamrul9/repochurn-cli/blob/main/CONTRIBUTING.md)

MIT licensed.
