import { existsSync } from 'node:fs';
import path from 'node:path';
import type { Companion } from './core/analyze.js';
import { CoChange, rankFiles } from './core/analyze.js';
import { categorize, DEFAULT_EXCLUDES, globMatcher } from './core/files.js';
import { isoWeek, weeksBetween } from './dates.js';
import { RepoChurnError } from './errors.js';
import { openLocal } from './git/repo.js';
import type { LoadOptions } from './load.js';
import { loadHistory } from './load.js';
import type { FileStats } from './types.js';

export interface Explanation {
    file: FileStats;
    /** How many files were ranked alongside it. */
    rankedFiles: number;
    since: string;
    companions: Companion[];
    activity: { week: string; commits: number }[];
    recent: { sha: string; date: string; author: string; subject: string; fix: boolean }[];
}

/** Everything the history says about one file. The path is relative to the current folder. */
export async function explain(file: string, options: LoadOptions = {}): Promise<Explanation> {
    let folder = path.dirname(path.resolve(file));
    while (!existsSync(folder)) folder = path.dirname(folder);
    const opened = await openLocal(folder);
    const repo = { ...opened, scope: '' };
    const target = path.posix.join(opened.scope, path.relative(folder, path.resolve(file)).replace(/\\/g, '/'));

    const history = await loadHistory(repo, { ...options, defaultExcludes: !globMatcher(DEFAULT_EXCLUDES)(target), include: [], exclude: [] });
    if (!history.tracked.has(target)) {
        throw new RepoChurnError(`"${file}" is not a file in the last commit.`, 'Check the path, or commit the file first.');
    }
    // Source files are ranked among themselves, as in the main report.
    const allFiles = categorize(target) !== 'source';
    const ranked = rankFiles(history.commits, { sizes: history.sizes, allFiles });
    const stats = ranked.find((f) => f.path === target);
    if (!stats) {
        throw new RepoChurnError(`"${file}" has not changed since ${history.since.toISOString().slice(0, 10)}.`, 'Go further back with --since, for example --since 5y.');
    }
    const touching = history.commits.filter((c) => c.files.some((f) => f.path === target));
    const weeks = new Map(weeksBetween(history.since.getTime(), history.until.getTime()).map((w) => [w, 0]));
    for (const c of touching) weeks.set(isoWeek(c.time), (weeks.get(isoWeek(c.time)) ?? 0) + 1);

    return {
        file: stats,
        rankedFiles: ranked.length,
        since: history.since.toISOString(),
        companions: new CoChange(history.commits, (p) => history.tracked.has(p)).companions(target, 0.3).slice(0, 8),
        activity: [...weeks].map(([week, commits]) => ({ week, commits })),
        recent: touching.slice(0, 5).map((c) => ({ sha: c.sha, date: new Date(c.time).toISOString(), author: c.author, subject: c.subject, fix: c.fix })),
    };
}
