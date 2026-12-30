import { existsSync, readFileSync, rmSync, statSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { measure } from '../core/files.js';
import { RepoChurnError } from '../errors.js';
import { git, GitError, gitStream, tryGit } from './exec.js';

export interface Repo {
    /** Folder to run git in. */
    dir: string;
    name: string;
    /** Folder being analysed, relative to the repository root. Empty means all of it. */
    scope: string;
    branch: string;
    /** The commit that HEAD points to. */
    head: string;
    /** Commits at the edge of a shallow clone. Git shows them as adding every file, so they are skipped. */
    boundary: Set<string>;
    remote: boolean;
    cleanup: () => void;
}

const SLUG = /^[\w.-]+\/[\w.-]+$/;
const URL_LIKE = /^(https?:\/\/|file:\/\/|ssh:\/\/|git@[\w.-]+:)/;
const MAX_BLOB = 2_000_000;

/** Returns a clone URL for "owner/repo" or a git URL, or null when the target is a local path. */
export function remoteUrl(target: string): string | null {
    if (URL_LIKE.test(target)) return target;
    if (existsSync(target)) return null;
    return SLUG.test(target) && !/^\.{1,2}\//.test(target) ? `https://github.com/${target}.git` : null;
}

export async function openLocal(target: string): Promise<Repo> {
    if (!existsSync(target)) {
        throw new RepoChurnError(`"${target}" is not a folder here.`, 'Pass a path, a GitHub repository like vercel/next.js, or a git URL.');
    }
    const cwd = path.resolve(statSync(target).isDirectory() ? target : path.dirname(target));
    // One call for everything, because starting git is slow on some computers.
    const info = await tryGit(['rev-parse', '--show-toplevel', '--show-prefix', ...DETAILS], cwd);
    if (info === null) return openBare(target, cwd);
    const [dir, prefix, ...details] = info.split('\n');
    const scope = prefix.replace(/\/$/, '');
    return { dir, name: path.basename(dir) + (scope ? `/${scope}` : ''), scope, ...readDetails(cwd, details), remote: false, cleanup: () => {} };
}

const DETAILS = ['--git-path', 'shallow', 'HEAD', '--abbrev-ref', 'HEAD'];

function readDetails(cwd: string, [shallow, head, branch]: string[]): Pick<Repo, 'head' | 'branch' | 'boundary'> {
    const file = path.resolve(cwd, shallow);
    return { head, branch, boundary: new Set(existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : []) };
}

/** Handles bare repositories, and explains why any other folder could not be opened. */
async function openBare(target: string, cwd: string): Promise<Repo> {
    try {
        await git(['rev-parse', '--git-dir'], cwd);
    } catch (err) {
        if (!(err instanceof GitError)) throw err;
        if (err.stderr.includes('dubious ownership')) {
            throw new RepoChurnError('Git will not read this folder, because it belongs to another user.', `If you trust it, run: git config --global --add safe.directory "${cwd.replace(/\\/g, '/')}"`);
        }
        throw new RepoChurnError(`"${path.resolve(target)}" is not a git repository.`, 'Run this inside a repository, or pass a GitHub repository like vercel/next.js.');
    }
    const info = await tryGit(['rev-parse', ...DETAILS], cwd);
    if (info === null) throw new RepoChurnError('This repository has no commits yet.');
    return { dir: cwd, name: path.basename(cwd), scope: '', ...readDetails(cwd, info.split('\n')), remote: false, cleanup: () => {} };
}

/** Clones only the history inside the window, without a checkout. Null means nothing happened in it. */
export async function openRemote(target: string, url: string, since: Date, ref?: string, onProgress?: (message: string) => void): Promise<Repo | null> {
    const dir = await mkdtemp(path.join(tmpdir(), 'repochurn-'));
    const cleanup = () => rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    process.once('exit', cleanup);
    const args = ['clone', '--progress', '--bare', '--single-branch', '--no-tags', `--shallow-since=${since.toISOString()}`];
    if (ref) args.push(`--branch=${ref}`);
    try {
        await git([...args, '--', url, dir], undefined, (text) => {
            // "Receiving objects:  45% (450/1000), 12.30 MiB | 1.20 MiB/s"
            const received = text.match(/Receiving objects: +(\d+%).*?(?:, ([^\r\n|]+\|[^\r\n,]+))?[\r\n,]/);
            if (received) onProgress?.(`Downloading recent history of ${target}: ${received[1]}${received[2] ? `, ${received[2].trim()}` : ''}`);
        });
    } catch (err) {
        cleanup();
        if (!(err instanceof GitError)) throw err;
        if (/shallow info|no commits selected/i.test(err.stderr)) return null;
        if (/not found|could not read username|authentication failed|repository .* does not exist/i.test(err.stderr)) {
            throw new RepoChurnError(`Could not find or open ${target}.`, 'Check the spelling. For a private repository, make sure "git clone" works for it on this computer.');
        }
        throw new RepoChurnError(`Could not download ${target}: ${err.stderr.match(/fatal: (.*)/)?.[1] ?? 'git clone failed.'}`);
    }
    const details = readDetails(dir, (await git(['rev-parse', ...DETAILS], dir)).split('\n'));
    const name = target.replace(/^https?:\/\/(github\.com\/)?/, '').replace(/\.git$/, '');
    return { dir, name, scope: '', ...details, remote: true, cleanup };
}

/** Turns a branch, tag or hash into a commit hash. */
export async function resolveCommit(dir: string, ref: string): Promise<string> {
    const sha = await tryGit(['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`], dir);
    if (sha === null) throw new RepoChurnError(`Could not find "${ref}" in this repository.`, 'Check the name, or fetch it first with git fetch.');
    return sha.trim().split('\n').pop()!;
}

export interface TrackedFile {
    sha: string;
    size: number;
}

/** Regular files at a commit. Symlinks and submodules are left out. */
export async function listFiles(dir: string, rev: string): Promise<Map<string, TrackedFile>> {
    const files = new Map<string, TrackedFile>();
    for (const line of (await git(['ls-tree', '-r', '-l', '-z', '--full-tree', rev], dir)).split('\0')) {
        const match = line.match(/^100\d{3} blob ([0-9a-f]+)\s+(\d+)\t([\s\S]+)$/);
        if (match) files.set(match[3], { sha: match[1], size: Number(match[2]) });
    }
    return files;
}

/** Counts lines in many files through a single git process. */
export async function measureFiles(dir: string, files: Map<string, TrackedFile>, wanted: Iterable<string>): Promise<Map<string, { lines: number; generated: boolean }>> {
    const paths = new Map<string, string[]>();
    for (const file of wanted) {
        const tracked = files.get(file);
        if (tracked && tracked.size <= MAX_BLOB) paths.set(tracked.sha, [...(paths.get(tracked.sha) ?? []), file]);
    }
    const result = new Map<string, { lines: number; generated: boolean }>();
    if (paths.size === 0) return result;

    let buffer: Buffer = Buffer.alloc(0);
    let current: { sha: string; size: number } | null = null;
    for await (const chunk of gitStream(['cat-file', '--batch'], dir, [...paths.keys()].join('\n') + '\n')) {
        buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
        for (;;) {
            if (!current) {
                const end = buffer.indexOf(10);
                if (end === -1) break;
                const [sha, , size] = buffer.subarray(0, end).toString('utf8').split(' ');
                buffer = buffer.subarray(end + 1);
                if (size === undefined) continue; // "<sha> missing"
                current = { sha, size: Number(size) };
            }
            if (buffer.length < current.size + 1) break;
            const stats = measure(buffer.subarray(0, current.size));
            for (const file of paths.get(current.sha) ?? []) result.set(file, stats);
            buffer = buffer.subarray(current.size + 1);
            current = null;
        }
    }
    return result;
}

/** Commits listed in .git-blame-ignore-revs, the usual place to record mass reformatting. */
export async function ignoredRevs(dir: string, tracked: Map<string, TrackedFile>): Promise<string[]> {
    const file = tracked.get('.git-blame-ignore-revs');
    if (!file) return [];
    const text = await git(['cat-file', 'blob', file.sha], dir);
    return text.split('\n').map((l) => l.replace(/#.*/, '').trim()).filter((l) => /^[0-9a-f]{40,64}$/.test(l));
}
