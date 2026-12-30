import { rankFiles } from './core/analyze.js';
import { categorize } from './core/files.js';
import { RepoChurnError } from './errors.js';
import { git } from './git/exec.js';
import { listFiles } from './git/repo.js';
import type { LoadOptions } from './load.js';
import { loadHistory, openTarget, sizesOf } from './load.js';

export interface Backtest {
    target: string;
    /** The date the ranking was made for. Only history before it was used. */
    cutoff: string;
    until: string;
    /** How many top files were tested. */
    top: number;
    sourceFiles: number;
    /** Bug-fix changes to source files after the cutoff. */
    laterFixes: number;
    /** Share of those that landed in the top files, 0 to 1. */
    caught: number;
    /** Share of all source files that the top files make up: what a random pick would catch. */
    shareOfFiles: number;
    /** Share of all source lines in the top files: what you would expect if bugs were spread evenly over lines. */
    shareOfLines: number;
    files: { path: string; laterFixes: number }[];
}

/** Ranks files as of the middle of the window, then checks where bug fixes landed afterwards. */
export async function backtest(target = '.', options: LoadOptions & { top?: number } = {}): Promise<Backtest> {
    const { top = 10, ...load } = options;
    const repo = await openTarget(target, load);
    try {
        const history = await loadHistory(repo, load);
        const cutoff = (history.since.getTime() + history.until.getTime()) / 2;
        const before = history.commits.filter((c) => c.time < cutoff);
        const after = history.commits.filter((c) => c.time >= cutoff);

        const rev = (await git(['rev-list', '-1', `--before=${new Date(cutoff).toISOString()}`, history.rev], repo.dir)).trim();
        if (!rev || before.length === 0) throw new RepoChurnError('Not enough history to test.', 'Use a longer window, for example --since 2y.');

        // The log names files as they are now. Look sizes up by the name each file had at the cutoff.
        const oldName = new Map<string, string>();
        for (const c of before) for (const f of c.files) if (!oldName.has(f.path)) oldName.set(f.path, f.rawPath);
        const tracked = await listFiles(repo.dir, rev);
        const oldSizes = await sizesOf(repo, tracked, [...tracked.keys()].filter((p) => categorize(p) === 'source'));
        const sizes = new Map([...oldName].flatMap(([now, then]) => (oldSizes.has(then) ? [[now, oldSizes.get(then)!] as const] : [])));

        const chosen = rankFiles(before, { sizes }).slice(0, top);
        const fixes = new Map<string, number>();
        let laterFixes = 0;
        for (const c of after) {
            if (!c.fix) continue;
            for (const f of c.files) {
                if (categorize(f.path) !== 'source') continue;
                laterFixes++;
                fixes.set(f.path, (fixes.get(f.path) ?? 0) + 1);
            }
        }
        if (laterFixes === 0) throw new RepoChurnError('No bug-fix commits found after the cutoff, so there is nothing to test against.', 'Use a longer window, for example --since 2y.');

        const lines = (list: Iterable<number>) => [...list].reduce((a, b) => a + b, 0);
        const files = chosen.map((f) => ({ path: f.path, laterFixes: fixes.get(f.path) ?? 0 }));
        return {
            target: repo.name,
            cutoff: new Date(cutoff).toISOString(),
            until: history.until.toISOString(),
            top: files.length,
            sourceFiles: oldSizes.size,
            laterFixes,
            caught: files.reduce((n, f) => n + f.laterFixes, 0) / laterFixes,
            shareOfFiles: files.length / oldSizes.size,
            shareOfLines: lines(chosen.map((f) => f.lines)) / lines(oldSizes.values()),
            files,
        };
    } finally {
        repo.cleanup();
    }
}
