import { CoChange, rankFiles } from './core/analyze.js';
import { categorize, isCode } from './core/files.js';
import { isBot } from './core/people.js';
import { RepoChurnError } from './errors.js';
import { git, tryGit } from './git/exec.js';
import { readDiff, readLog } from './git/log.js';
import { openLocal, resolveCommit } from './git/repo.js';
import type { LoadOptions } from './load.js';
import { loadHistory } from './load.js';

export type Level = 'low' | 'medium' | 'high';
export const LEVELS: Level[] = ['low', 'medium', 'high'];

export interface Finding {
    kind: 'missing-companion' | 'hotspot' | 'large-change' | 'unfamiliar-file';
    level: Level;
    /** The file to look at. Empty when the finding is about the whole change. */
    file: string;
    message: string;
}

export interface Reviewer {
    name: string;
    /** Changed files this person has worked on, the ones they know best first. */
    files: string[];
    /** Their share of recent work on the changed files, 0 to 1. Newer commits count more. */
    share: number;
}

export interface CheckResult {
    schemaVersion: 1;
    /** What the change was compared with. */
    base: string;
    since: string;
    level: Level;
    files: { path: string; added: number; deleted: number; rank: number | null; changes: number; fixes: number }[];
    codeLines: number;
    findings: Finding[];
    reviewers: Reviewer[];
    warnings: string[];
}

export interface CheckOptions extends Omit<LoadOptions, 'ref' | 'until'> {
    /** Branch or commit to compare with. Default: the pull request's base in CI, otherwise the main branch. */
    base?: string;
    /** Check only what is staged, for use in a pre-commit hook. */
    staged?: boolean;
}

const DAY = 86_400_000;
const MISSING_STRENGTH = 0.6;
const MAX_MISSING = 5;
const LARGE = 400;
const VERY_LARGE = 1000;

async function findBase(dir: string): Promise<{ base: string; commit: string }> {
    const pullRequest = process.env.GITHUB_BASE_REF ? [`refs/remotes/origin/${process.env.GITHUB_BASE_REF}`] : [];
    const wanted = [...pullRequest, 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main', 'refs/remotes/origin/master', 'refs/heads/main', 'refs/heads/master'];
    const refs = (await git(['for-each-ref', '--format=%(refname) %(objectname) %(symref)', ...wanted], dir)).split('\n').map((l) => l.split(' '));
    for (const name of wanted) {
        const ref = refs.find(([refname]) => refname === name);
        if (ref) return { base: (ref[2] || name).replace(/^refs\/(remotes|heads)\//, ''), commit: ref[1] };
    }
    throw new RepoChurnError('Could not tell which branch to compare with.', 'Name it, for example: repochurn check develop');
}

const percent = (n: number) => `${Math.round(n * 100)}%`;
const worst = (levels: Level[]) => LEVELS[Math.max(0, ...levels.map((l) => LEVELS.indexOf(l)))];

/** Compares the current branch, including uncommitted edits, with what history says usually happens. */
export async function check(target = '.', options: CheckOptions = {}): Promise<CheckResult> {
    const repo = { ...(await openLocal(target)), scope: '' };
    const { dir } = repo;

    let base = 'HEAD';
    let start = repo.head;
    if (!options.staged) {
        const target = options.base ? { base: options.base, commit: await resolveCommit(dir, options.base) } : await findBase(dir);
        base = target.base;
        const mergeBase = await tryGit(['merge-base', target.commit, repo.head], dir);
        if (mergeBase === null) {
            throw new RepoChurnError(`This branch and ${base} have no shared history here.`, 'If this is a shallow clone, run "git fetch --unshallow", or set "fetch-depth: 0" in GitHub Actions.');
        }
        start = mergeBase.trim();
    }

    const [changed, history, me] = await Promise.all([
        readDiff(dir, options.staged ? ['--cached', start] : [start]),
        // History stops where the branch starts, so the change is never judged against itself.
        loadHistory({ ...repo, head: start }, options),
        changeAuthors(dir, start, repo.head),
    ]);
    const { commits, tracked, sizes } = history;
    const ranked = rankFiles(commits, { sizes });
    const byPath = new Map(ranked.map((f) => [f.path, f]));

    // A renamed file has its history under the old name.
    const files = changed.map((f) => ({ ...f, was: f.from ?? f.path }));
    const inChange = new Set(files.flatMap((f) => [f.path, f.was]));
    const findings: Finding[] = [];

    const coChange = new CoChange(commits, (p) => tracked.has(p));
    const missing = new Map<string, { because: string; shared: number; strength: number }>();
    for (const file of files) {
        for (const c of coChange.companions(file.was, MISSING_STRENGTH)) {
            // Improving a test on its own is normal, so it does not call for the code it covers.
            if (categorize(file.path) === 'test' && categorize(c.path) !== 'test') continue;
            const seen = missing.get(c.path);
            if (!inChange.has(c.path) && (!seen || seen.strength < c.strength)) missing.set(c.path, { because: file.path, ...c });
        }
    }
    const likeliest = [...missing].sort(([, a], [, b]) => b.strength - a.strength || b.shared - a.shared).slice(0, MAX_MISSING);
    for (const [path, { because, shared, strength }] of likeliest) {
        findings.push({
            kind: 'missing-companion',
            level: strength >= 0.85 && shared >= 8 ? 'high' : 'medium',
            file: path,
            message: `Not in this change, but ${percent(strength)} of changes to ${because} also changed it (${shared} times).`,
        });
    }

    const hot = Math.max(3, Math.ceil(ranked.length * 0.05));
    for (const file of files) {
        const stats = byPath.get(file.was);
        if (!stats || stats.rank > hot || stats.changes < 5) continue;
        findings.push({
            kind: 'hotspot',
            level: 'medium',
            file: file.path,
            message: `Ranks ${stats.rank} of ${ranked.length} source files: ${stats.changes} changes since ${history.since.toISOString().slice(0, 10)}, ${stats.fixes} of them bug fixes.`,
        });
    }

    const code = files.filter((f) => isCode(categorize(f.path)));
    const codeLines = code.reduce((n, f) => n + f.added + f.deleted, 0);
    if (codeLines > LARGE) {
        findings.push({
            kind: 'large-change',
            level: codeLines > VERY_LARGE ? 'high' : 'medium',
            file: '',
            message: `${codeLines.toLocaleString('en')} changed lines of code. Changes over ${LARGE} lines are hard to review well, so consider splitting it.`,
        });
    }

    const isMe = new Set(commits.filter((c) => me.has(c.author.toLowerCase()) || me.has(c.email.toLowerCase())).map((c) => c.author));
    for (const file of files) {
        const stats = byPath.get(file.was);
        const owner = stats?.authors[0];
        if (!stats || !owner || stats.changes < 5 || owner.share < 0.7 || stats.authors.some((a) => isMe.has(a.name))) continue;
        findings.push({
            kind: 'unfamiliar-file',
            level: 'low',
            file: file.path,
            message: `You have not changed this file before. ${owner.name} made ${percent(owner.share)} of its changes.`,
        });
    }

    findings.sort((a, b) => LEVELS.indexOf(b.level) - LEVELS.indexOf(a.level));
    return {
        schemaVersion: 1,
        base,
        since: history.since.toISOString(),
        level: worst(findings.map((f) => f.level)),
        files: files.map(({ path, was, added, deleted }) => {
            const stats = byPath.get(was);
            return { path, added, deleted, rank: stats?.rank ?? null, changes: stats?.changes ?? 0, fixes: stats?.fixes ?? 0 };
        }),
        codeLines,
        findings,
        reviewers: suggestReviewers(commits, files, isMe, history.until.getTime()),
        warnings: history.warnings,
    };
}

/** Names and emails of whoever wrote the change, lower-cased. */
async function changeAuthors(dir: string, start: string, head: string): Promise<Set<string>> {
    const config = await tryGit(['config', '--get-regexp', '^user\\.(name|email)$'], dir);
    const me = new Set((config ?? '').split('\n').map((l) => l.replace(/^\S+ ?/, '').toLowerCase()).filter(Boolean));
    if (start !== head) {
        for await (const c of readLog(dir, { rev: `${start}..${head}` })) me.add(c.author.toLowerCase()).add(c.email.toLowerCase());
    }
    return me;
}

function suggestReviewers(commits: { author: string; time: number; files: { path: string }[] }[], files: { path: string; was: string }[], isMe: Set<string>, now: number): Reviewer[] {
    const nameNow = new Map(files.map((f) => [f.was, f.path]));
    const people = new Map<string, { weight: number; files: Map<string, number> }>();
    const lastActive = new Map<string, number>();
    let total = 0;
    for (const c of commits) {
        lastActive.set(c.author, Math.max(lastActive.get(c.author) ?? 0, c.time));
        if (isMe.has(c.author) || isBot(c.author)) continue;
        const weight = 0.5 ** ((now - c.time) / (90 * DAY));
        for (const f of c.files) {
            const path = nameNow.get(f.path);
            if (!path) continue;
            const person = people.get(c.author) ?? { weight: 0, files: new Map() };
            person.weight += weight;
            person.files.set(path, (person.files.get(path) ?? 0) + weight);
            people.set(c.author, person);
            total += weight;
        }
    }
    return [...people]
        .filter(([name]) => now - lastActive.get(name)! < 180 * DAY)
        .sort(([a, x], [b, y]) => y.weight - x.weight || a.localeCompare(b))
        .slice(0, 3)
        .map(([name, p]) => ({
            name,
            files: [...p.files].sort((a, b) => b[1] - a[1]).map(([path]) => path),
            share: p.weight / total,
        }));
}
