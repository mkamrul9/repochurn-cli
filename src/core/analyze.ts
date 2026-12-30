import { isoWeek, weeksBetween } from '../dates.js';
import type { AiStats, Commit, Contributor, Coupling, FileStats, Ownership, Report } from '../types.js';
import { categorize, isCode } from './files.js';
import { isAiAssisted, isBot, isFix, unifyAuthors } from './people.js';

const DAY = 86_400_000;
/** Bigger commits are usually renames, reformatting or imports, and don't show which files belong together. */
const MAX_COUPLED_FILES = 30;
const MIN_SHARED = 5;
const MIN_STRENGTH = 0.5;
const FOLLOW_UP = 14 * DAY;
const MIN_FIX_SAMPLE = 30;

export interface PreparedCommit extends Commit {
    fix: boolean;
    ai: boolean;
}

export interface FileFilter {
    /** Return false to leave a file out of every part of the analysis. */
    keep: (path: string) => boolean;
    includeBots?: boolean;
    /** Commit hashes to leave out. */
    skip?: Set<string>;
}

/** Drops bot and ignored commits, applies the file filter and gives each person a single name. */
export function prepare(commits: Commit[], { keep, includeBots = false, skip }: FileFilter): { commits: PreparedCommit[]; bots: number } {
    let bots = 0;
    const kept: PreparedCommit[] = [];
    for (const commit of commits) {
        if (skip?.has(commit.sha)) continue;
        const files = commit.files.filter((f) => keep(f.path));
        if (files.length === 0) continue;
        const ai = isAiAssisted(commit);
        // AI agents often commit as "[bot]" accounts, but the code they write is still code to maintain.
        if (!includeBots && !ai && isBot(commit.author, commit.email)) {
            bots++;
            continue;
        }
        kept.push({ ...commit, files, ai, fix: isFix(commit.subject) });
    }
    const names = unifyAuthors(kept);
    for (const commit of kept) commit.author = names.get(commit.author)!;
    return { commits: kept, bots };
}

/** Often changed, and big enough to be hard to change. The square root keeps size from drowning out frequency. */
export function hotness(changes: number, lines: number): number {
    return changes * Math.sqrt(lines);
}

export interface RankOptions {
    /** Current line counts. A file that is not here no longer exists, so it is left out. */
    sizes: Map<string, number>;
    /** Rank tests, config and docs too, not only source files. */
    allFiles?: boolean;
}

export function rankFiles(commits: PreparedCommit[], { sizes, allFiles = false }: RankOptions): FileStats[] {
    const files = new Map<string, { stats: FileStats; byAuthor: Map<string, number>; time: number }>();
    for (const commit of commits) {
        for (const change of commit.files) {
            const lines = sizes.get(change.path);
            const category = categorize(change.path);
            if (!lines || (!allFiles && category !== 'source')) continue;
            let file = files.get(change.path);
            if (!file) {
                const stats = { path: change.path, category, score: 0, rank: 0, changes: 0, fixes: 0, added: 0, deleted: 0, lines, authors: [], lastChanged: '' };
                file = { stats, byAuthor: new Map(), time: 0 };
                files.set(change.path, file);
            }
            file.stats.changes++;
            if (commit.fix) file.stats.fixes++;
            file.stats.added += change.added;
            file.stats.deleted += change.deleted;
            file.time = Math.max(file.time, commit.time);
            file.byAuthor.set(commit.author, (file.byAuthor.get(commit.author) ?? 0) + 1);
        }
    }
    const heat = (f: { stats: FileStats }) => hotness(f.stats.changes, f.stats.lines);
    const ranked = [...files.values()].sort((a, b) => heat(b) - heat(a) || (a.stats.path < b.stats.path ? -1 : 1));
    return ranked.map((file, i) => ({
        ...file.stats,
        rank: i + 1,
        score: Math.round((heat(file) / heat(ranked[0])) * 100),
        authors: ownership(file.byAuthor),
        lastChanged: new Date(file.time).toISOString(),
    }));
}

function ownership(byAuthor: Map<string, number>): Ownership[] {
    const total = [...byAuthor.values()].reduce((a, b) => a + b, 0);
    return [...byAuthor]
        .map(([name, changes]) => ({ name, changes, share: changes / total }))
        .sort((a, b) => b.changes - a.changes || a.name.localeCompare(b.name));
}

export interface Companion {
    path: string;
    shared: number;
    /** Share of the first file's changes that also changed this one, 0 to 1. */
    strength: number;
}

/** Knows which files change in the same commits. */
export class CoChange {
    private readonly byFile = new Map<string, Set<number>>();
    private readonly commits: string[][] = [];

    constructor(commits: PreparedCommit[], exists: (path: string) => boolean) {
        for (const commit of commits) {
            if (commit.files.length > MAX_COUPLED_FILES) continue;
            const paths = [...new Set(commit.files.map((f) => f.path))].filter(exists);
            const id = this.commits.push(paths) - 1;
            for (const p of paths) {
                const ids = this.byFile.get(p);
                if (ids) ids.add(id);
                else this.byFile.set(p, new Set([id]));
            }
        }
    }

    /** Files that usually change when this one does, strongest first. */
    companions(path: string, minStrength = MIN_STRENGTH): Companion[] {
        const ids = this.byFile.get(path);
        if (!ids || ids.size < MIN_SHARED) return [];
        const counts = new Map<string, number>();
        for (const id of ids) {
            for (const other of this.commits[id]) if (other !== path) counts.set(other, (counts.get(other) ?? 0) + 1);
        }
        return [...counts]
            .map(([other, shared]) => ({ path: other, shared, strength: shared / ids.size }))
            .filter((c) => c.shared >= MIN_SHARED && c.strength >= minStrength)
            .sort((a, b) => b.strength - a.strength || b.shared - a.shared || (a.path < b.path ? -1 : 1));
    }

    pairs(): Coupling[] {
        const found = new Map<string, Coupling>();
        for (const file of this.byFile.keys()) {
            for (const c of this.companions(file)) {
                const [a, b] = file < c.path ? [file, c.path] : [c.path, file];
                const known = found.get(`${a}\0${b}`);
                if (known && known.strength >= c.strength) continue;
                found.set(`${a}\0${b}`, { a, b, shared: c.shared, strength: c.strength, expected: isExpectedPair(a, b) });
            }
        }
        // A pair seen together 20 times is better evidence than a perfect 5 out of 5, so rank on both.
        const weight = (c: Coupling) => c.strength * Math.log2(c.shared + 1);
        return [...found.values()].sort((x, y) => weight(y) - weight(x) || (x.a + x.b < y.a + y.b ? -1 : 1));
    }
}

/** A file and its test, header, styles or story. Their names already say they belong together. */
export function isExpectedPair(a: string, b: string): boolean {
    const stem = (path: string) => {
        const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase().replace(/\..*$/, '');
        return categorize(path) === 'test' ? name.replace(/^test_|[_-]?(tests?|spec)$/g, '') : name;
    };
    return stem(a) === stem(b) && !['index', 'mod', '__init__', ''].includes(stem(a));
}

/**
 * How many people could leave before over half the files have nobody who knows them. Someone knows a file when
 * they made at least a quarter of its changes. Removes the person who knows the most files first.
 */
export function busFactor(files: FileStats[]): number {
    const experts = files
        .map((f) => new Set(f.authors.filter((a) => a.share >= 0.25).map((a) => a.name)))
        .filter((e) => e.size > 0);
    let removed = 0;
    let orphaned = 0;
    while (experts.length > 0 && orphaned <= experts.length / 2) {
        const counts = new Map<string, number>();
        for (const e of experts) for (const name of e) counts.set(name, (counts.get(name) ?? 0) + 1);
        const [name] = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
        for (const e of experts) if (e.delete(name) && e.size === 0) orphaned++;
        removed++;
    }
    return removed;
}

/** Compares how often AI-assisted and other code changes are followed by a bug fix to the same file. */
export function aiStats(commits: PreparedCommit[], now: number): AiStats | null {
    const count = commits.filter((c) => c.ai).length;
    if (count === 0) return null;

    const byFile = new Map<string, PreparedCommit[]>();
    for (const c of commits) {
        for (const f of c.files) {
            if (!isCode(categorize(f.path))) continue;
            const list = byFile.get(f.path);
            if (list) list.push(c);
            else byFile.set(f.path, [c]);
        }
    }
    const ai = { changes: 0, fixed: 0 };
    const other = { changes: 0, fixed: 0 };
    for (const list of byFile.values()) {
        list.sort((a, b) => a.time - b.time);
        list.forEach((change, i) => {
            // Skip fixes, which are the outcome being measured, and changes that have not had their 14 days yet.
            if (change.fix || change.time > now - FOLLOW_UP) return;
            const group = change.ai ? ai : other;
            group.changes++;
            for (let j = i + 1; j < list.length && list[j].time - change.time <= FOLLOW_UP; j++) {
                if (!list[j].fix) continue;
                group.fixed++;
                break;
            }
        });
    }
    const rate = (g: typeof ai) => ({ changes: g.changes, rate: g.fixed / g.changes });
    const enough = ai.changes >= MIN_FIX_SAMPLE && other.changes >= MIN_FIX_SAMPLE;
    return { commits: count, share: count / commits.length, followUpFixes: enough ? { ai: rate(ai), other: rate(other) } : null };
}

function countPeople(commits: PreparedCommit[]): Contributor[] {
    const people = new Map<string, { stats: Contributor; time: number }>();
    for (const c of commits) {
        const p = people.get(c.author) ?? { stats: { name: c.author, commits: 0, added: 0, deleted: 0, lastActive: '' }, time: 0 };
        p.stats.commits++;
        p.time = Math.max(p.time, c.time);
        for (const f of c.files) {
            p.stats.added += f.added;
            p.stats.deleted += f.deleted;
        }
        people.set(c.author, p);
    }
    return [...people.values()]
        .map((p) => ({ ...p.stats, lastActive: new Date(p.time).toISOString() }))
        .sort((a, b) => b.commits - a.commits || a.name.localeCompare(b.name));
}

function concentration(files: FileStats[]): Report['concentration'] {
    if (files.length < 30) return null;
    const top = files.slice(0, 10);
    const sum = (list: FileStats[], key: 'changes' | 'fixes') => list.reduce((n, f) => n + f[key], 0);
    return {
        files: top.length,
        shareOfFiles: top.length / files.length,
        shareOfChanges: sum(top, 'changes') / sum(files, 'changes'),
        shareOfFixes: sum(files, 'fixes') ? sum(top, 'fixes') / sum(files, 'fixes') : 0,
    };
}

export interface BuildOptions extends RankOptions {
    /** Whether a path still exists, including files too big or too generated to rank. */
    exists: (path: string) => boolean;
    target: Report['target'];
    since: Date;
    until: Date;
    bots?: number;
    warnings?: string[];
}

/** Builds the full report. Lists are complete, and renderers decide how much to show. */
export function buildReport(commits: PreparedCommit[], options: BuildOptions): Report {
    const { target, since, until, exists, bots = 0, warnings = [] } = options;
    const files = rankFiles(commits, options);
    const people = countPeople(commits);

    const weeks = new Map(weeksBetween(since.getTime(), until.getTime()).map((w) => [w, 0]));
    for (const c of commits) {
        const week = isoWeek(c.time);
        weeks.set(week, (weeks.get(week) ?? 0) + 1);
    }

    return {
        schemaVersion: 1,
        target,
        window: { since: since.toISOString(), until: until.toISOString() },
        totals: {
            commits: commits.length,
            contributors: people.length,
            filesChanged: new Set(commits.flatMap((c) => c.files.map((f) => f.path))).size,
            added: people.reduce((n, p) => n + p.added, 0),
            deleted: people.reduce((n, p) => n + p.deleted, 0),
            botCommitsSkipped: bots,
        },
        concentration: concentration(files),
        hotspots: files,
        coupling: new CoChange(commits, exists).pairs(),
        knowledge: {
            busFactor: busFactor(files),
            singleOwner: files.filter((f) => f.changes >= MIN_SHARED && f.authors[0].share >= 0.8),
        },
        contributors: people,
        activity: [...weeks].map(([week, n]) => ({ week, commits: n })).sort((a, b) => a.week.localeCompare(b.week)),
        ai: aiStats(commits, until.getTime()),
        warnings,
    };
}
