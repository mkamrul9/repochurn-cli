# Changelog

## 3.0.1

- Added a [guide](docs/GUIDE.md) with first steps, recipes and troubleshooting.
- Clearer README, npm description and keywords. The tool itself has not changed.

## 3.0.0

Version 3 reads git history directly instead of sampling the GitHub API.

### New

- Works on local repositories, any git host and private code. No token, no rate limits, and every commit in the period counts. Version 2 looked at the latest 100.
- `check` warns about files you probably forgot, hotspots and large changes, and suggests reviewers. Available as a GitHub Action.
- `report` writes an interactive HTML page.
- `explain` shows the history of one file, and `backtest` tests the ranking against your own past.
- Files that change together, bus factor, bug-fix counts and AI-assisted commits.
- `--since`, `--until`, `--include`, `--ref` and real glob patterns.
- Can be imported from code.

### Fixed

- Churn counted every line twice.
- Files under `src/` were labelled "config", because "src" contains "rc".
- JSON written to stdout started with a line from dotenv, so it could not be parsed.
- Weeks around New Year were labelled with the wrong year or number.
- Mistakes in `.repochurnrc` were ignored without a word.

### Changed

- Needs Node.js 22.12 or newer. Version 2 needed that too, but did not say so.
- The default period is 12 months, or 90 days for remote repositories. It was 30 days.
- `--exclude dist` matches files and folders with that exact name, not any path that contains the text.
- The JSON and CSV formats have new fields. JSON has a `schemaVersion`.
- Errors exit with code 2. Code 1 now means that `check --fail-on` was reached.
- Stars, forks and open issues are gone, along with `GITHUB_TOKEN` and `.env`.
- `axios`, `boxen` and `dotenv` are no longer dependencies.
