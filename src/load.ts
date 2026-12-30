import type { PreparedCommit } from './core/analyze.js';
import { buildReport, prepare } from './core/analyze.js';
import { DEFAULT_EXCLUDES, globMatcher } from './core/files.js';
import { parseDate } from './dates.js';
import { RepoChurnError } from './errors.js';
import { readLog } from './git/log.js';
import type { Repo, TrackedFile } from './git/repo.js';
import { ignoredRevs, listFiles, measureFiles, openLocal, openRemote, remoteUrl, resolveCommit } from './git/repo.js';
import type { Commit, Report } from './types.js';

export interface LoadOptions {
    /** Start of the window: "2025-01-31", "90d", "6 months". Default: 12 months, or 90 days for a remote repository. */
    since?: string;
    until?: string;
    /** Branch, tag or commit to analyse. Default: the current branch, or the default branch of a remote. */
    ref?: string;
    /** Only analyse files matching these gitignore-style patterns. */
    include?: string[];
    /** Leave out files matching these patterns, on top of the built-in list. */
    exclude?: string[];
    /** Set to false to keep lockfiles, build output and other files that are normally left out. */
    defaultExcludes?: boolean;
    includeBots?: boolean;
    onProgress?: (message: string) => void;
}

export interface AnalyzeOptions extends LoadOptions {
    /** Rank tests, config and docs too, not only source files. */
    allFiles?: boolean;
}

/** Everything known about a repository's window, ready to analyse. */
export interface History {
    repo: Repo;
    rev: string;
    since: Date;
    until: Date;
    commits: PreparedCommit[];
    bots: number;
    tracked: Map<string, TrackedFile>;
    /** Lines per file, without binary, generated and very large files. */
    sizes: Map<string, number>;
    warnings: string[];
}

function windowOf(options: LoadOptions, remote: boolean): { since: Date; until: Date } {
    const until = options.until ? parseDate(options.until) : new Date();
    const since = options.since ? parseDate(options.since) : parseDate(remote ? '90d' : '12 months', until);
    if (since >= until) throw new RepoChurnError('The start of the window must be before its end.');
    return { since, until };
}

/** Opens a path, "owner/repo" or git URL. Call repo.cleanup() when done: remote repositories live in a temporary folder. */
export async function openTarget(target: string, options: LoadOptions = {}): Promise<Repo> {
    const url = remoteUrl(target);
    if (!url) return openLocal(target);
    const { since } = windowOf(options, true);
    options.onProgress?.(`Downloading recent history of ${target}`);
    const repo = await openRemote(target, url, since, options.ref, options.onProgress);
    if (!repo) throw noCommits(target, since);
    return repo;
}

function noCommits(name: string, since: Date): RepoChurnError {
    return new RepoChurnError(
        `No commits to analyse in ${name} since ${since.toISOString().slice(0, 10)}.`,
        'Go further back with --since, for example --since 3y.',
    );
}

export async function sizesOf(repo: Repo, tracked: Map<string, TrackedFile>, wanted: Iterable<string>): Promise<Map<string, number>> {
    const sizes = new Map<string, number>();
    for (const [file, { lines, generated }] of await measureFiles(repo.dir, tracked, wanted)) {
        if (lines > 0 && !generated) sizes.set(file, lines);
    }
    return sizes;
}

export async function loadHistory(repo: Repo, options: LoadOptions = {}): Promise<History> {
    const { since, until } = windowOf(options, repo.remote);
    const rev = options.ref && !repo.remote ? await resolveCommit(repo.dir, options.ref) : repo.head;
    const warnings: string[] = [];

    const builtIn = options.defaultExcludes === false ? [] : DEFAULT_EXCLUDES;
    options.onProgress?.('Reading commits');
    const tracked = await listFiles(repo.dir, rev);
    const excluded = globMatcher([...builtIn, ...(options.exclude ?? [])]);
    const included = options.include?.length ? globMatcher(options.include) : () => true;
    // Diffing a big lockfile can take longer than everything else. Naming more than a few files slows git down again.
    const skip = [...tracked].filter(([file, { size }]) => size > 50_000 && excluded(file)).sort(([, a], [, b]) => b.size - a.size).slice(0, 10).map(([file]) => file);
    const raw: Commit[] = [];
    for await (const commit of readLog(repo.dir, { rev, since, until, scope: repo.scope, skip })) {
        raw.push(commit);
        if (raw.length % 1000 === 0) options.onProgress?.(`Reading commits: ${raw.length.toLocaleString('en')}`);
    }
    if (!repo.remote && raw.some((c) => repo.boundary.has(c.sha))) {
        warnings.push('This is a shallow clone, so older history is missing. Run "git fetch --unshallow", or set "fetch-depth: 0" in GitHub Actions.');
    }

    const ignored = new Set([...repo.boundary, ...(await ignoredRevs(repo.dir, tracked))]);
    const { commits, bots } = prepare(raw, { keep: (p) => included(p) && !excluded(p), includeBots: options.includeBots, skip: ignored });

    options.onProgress?.('Measuring files');
    const sizes = await sizesOf(repo, tracked, new Set(commits.flatMap((c) => c.files.map((f) => f.path))));
    return { repo, rev, since, until, commits, bots, tracked, sizes, warnings };
}

export function reportFrom(history: History, options: AnalyzeOptions = {}): Report {
    const { repo, rev, since, until, commits, bots, tracked, sizes, warnings } = history;
    return buildReport(commits, {
        target: { name: repo.name, branch: options.ref ?? repo.branch, commit: rev },
        since, until, bots, sizes, warnings,
        exists: (p) => tracked.has(p),
        allFiles: options.allFiles,
    });
}

/** Analyses a local path, a GitHub "owner/repo" or a git URL. */
export async function analyze(target = '.', options: AnalyzeOptions = {}): Promise<Report> {
    const repo = await openTarget(target, options);
    try {
        const history = await loadHistory(repo, options);
        if (history.commits.length === 0) throw noCommits(repo.name, history.since);
        return reportFrom(history, options);
    } finally {
        repo.cleanup();
    }
}
