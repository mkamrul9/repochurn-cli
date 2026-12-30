# Contributing

You need Node.js 22.12 or newer and git.

```bash
npm ci                          # also builds
npm run dev -- check            # run from source
npm run lint                    # type-check the code and the tests
npm test                        # builds small git repositories in a temporary folder
```

- Analysis goes in `src/core` and stays free of input and output, so it is easy to test.
- Add a test for every bug fix. `makeRepo` in `test/helpers.ts` creates a repository from a list of commits.
- If you change the ranking, run `repochurn backtest` on a few projects before and after, and put the numbers in the pull request.
- The JSON output is an interface. Adding fields is fine; renaming or removing them needs a new `schemaVersion`.
- Write commit messages like `feat: ...`, `fix: ...` or `docs: ...`.
