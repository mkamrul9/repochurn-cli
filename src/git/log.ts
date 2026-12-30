import { StringDecoder } from 'node:string_decoder';
import type { Commit, FileChange } from '../types.js';
import { gitStream } from './exec.js';

// Control characters mark the header so that no subject, name or path can be mistaken for one.
const FORMAT = '%x01%H%x1f%aN%x1f%aE%x1f%ct%x1f%s%x1f%(trailers:key=Co-authored-by,valueonly,unfold,separator=%x1d)%x02';

export interface LogOptions {
    rev: string;
    since?: Date;
    until?: Date;
    /** Limit to this folder, relative to the repository root. */
    scope?: string;
    /** Files that git should not diff at all. */
    skip?: string[];
}

async function* tokens(chunks: AsyncIterable<Buffer>): AsyncGenerator<string> {
    const decoder = new StringDecoder('utf8');
    let rest = '';
    for await (const chunk of chunks) {
        const parts = (rest + decoder.write(chunk)).split('\0');
        rest = parts.pop()!;
        yield* parts;
    }
    rest += decoder.end();
    if (rest) yield rest;
}

/**
 * Parses `git log -z --numstat`, newest commit first. Because it walks backwards, each rename tells us which
 * current file an older path belongs to, so a file keeps its history when it moves.
 */
export async function* parseLog(chunks: AsyncIterable<Buffer>): AsyncGenerator<Commit> {
    const currentName = new Map<string, string>();
    let commit: Commit | null = null;
    let renames: [string, string][] = [];
    let pending: { added: number; deleted: number; binary: boolean; from?: string } | null = null;

    const finish = () => {
        // Applied after the whole commit is read, so swapped names (a to b, b to a) resolve correctly.
        const resolved = renames.map(([from, to]) => [from, currentName.get(to) ?? to] as const);
        for (const [from, to] of resolved) currentName.set(from, to);
        renames = [];
    };
    const add = (rawPath: string, change: Omit<FileChange, 'path' | 'rawPath'>) => {
        commit?.files.push({ path: currentName.get(rawPath) ?? rawPath, rawPath, ...change });
    };

    for await (const token of tokens(chunks)) {
        if (pending) {
            if (pending.from === undefined) {
                pending.from = token;
                continue;
            }
            const { from } = pending;
            add(token, pending);
            renames.push([from, token]);
            pending = null;
            continue;
        }
        if (token.startsWith('\x01')) {
            finish();
            if (commit) yield commit;
            const [sha, author, email, time, subject, coAuthors] = token.slice(1, token.lastIndexOf('\x02')).split('\x1f');
            commit = {
                sha, author, email, subject,
                time: Number(time) * 1000,
                coAuthors: coAuthors ? coAuthors.split('\x1d') : [],
                files: [],
            };
            continue;
        }
        const entry = token.match(/^\n?(\d+|-)\t(\d+|-)\t([\s\S]*)$/);
        if (!entry) continue;
        const change = { added: Number(entry[1]) || 0, deleted: Number(entry[2]) || 0, binary: entry[1] === '-' };
        if (entry[3] === '') pending = change;
        else add(entry[3], change);
    }
    if (commit) yield commit;
}

export function readLog(cwd: string, { rev, since, until, scope, skip = [] }: LogOptions): AsyncGenerator<Commit> {
    const args = ['log', '-z', '--numstat', '--no-merges', '--full-history', '-M', '--no-ext-diff', '--no-textconv', '--no-show-signature', `--format=${FORMAT}`];
    if (since) args.push(`--since=${since.toISOString()}`);
    if (until) args.push(`--until=${until.toISOString()}`);
    args.push('--end-of-options', rev, '--');
    if (scope) args.push(`:(top,literal)${scope}`);
    else if (skip.length) args.push(':(top)');
    args.push(...skip.map((file) => `:(top,exclude,literal)${file}`));
    return parseLog(gitStream(args, cwd));
}

/** Reads a `git diff` through the same parser. Pass the arguments that select what to compare. */
export async function readDiff(cwd: string, args: string[]): Promise<FileChange[]> {
    async function* chunks() {
        yield Buffer.from(`\x01${'\x1f'.repeat(5)}\x02\0`);
        yield* gitStream(['diff', '-z', '--numstat', '-M', '--no-ext-diff', '--no-textconv', ...args, '--'], cwd);
    }
    for await (const commit of parseLog(chunks())) return commit.files;
    return [];
}
