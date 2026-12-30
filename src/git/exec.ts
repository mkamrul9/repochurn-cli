import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { RepoChurnError } from '../errors.js';

/** English messages, no lock files and no password prompts. */
const ENV = { LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' };

export class GitError extends Error {
    constructor(readonly args: string[], readonly stderr: string) {
        super(stderr.trim() || `git ${args[0]} failed`);
        this.name = 'GitError';
    }
}

function start(args: string[], cwd: string | undefined, onStderr?: (text: string) => void): { child: ChildProcessWithoutNullStreams; done: Promise<void> } {
    const child = spawn('git', args, { cwd, env: { ...process.env, ...ENV }, windowsHide: true });
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
        stderr += chunk;
        onStderr?.(chunk);
    });
    const done = new Promise<void>((resolve, reject) => {
        child.on('error', (err: NodeJS.ErrnoException) => {
            const missing = err.code === 'ENOENT';
            reject(missing ? new RepoChurnError('Could not run git.', 'Install git and make sure it is on your PATH: https://git-scm.com') : err);
        });
        child.on('close', (code) => (code === 0 ? resolve() : reject(new GitError(args, stderr))));
    });
    // The caller awaits this after reading stdout; until then a rejection is not unhandled.
    done.catch(() => {});
    return { child, done };
}

/** Runs git without a shell, so paths and refs are never interpreted as commands. */
export async function* gitStream(args: string[], cwd?: string, input?: string, onStderr?: (text: string) => void): AsyncGenerator<Buffer> {
    const { child, done } = start(args, cwd, onStderr);
    child.stdin.on('error', () => {}); // git may exit before reading all of its input
    child.stdin.end(input);
    let finished = false;
    try {
        for await (const chunk of child.stdout) yield chunk as Buffer;
        finished = true;
    } finally {
        if (!finished) child.kill();
    }
    await done;
}

export async function git(args: string[], cwd?: string, onStderr?: (text: string) => void): Promise<string> {
    const chunks: Buffer[] = [];
    for await (const chunk of gitStream(args, cwd, undefined, onStderr)) chunks.push(chunk);
    return Buffer.concat(chunks).toString('utf8');
}

/** Like git(), but returns null when the command fails. */
export async function tryGit(args: string[], cwd?: string): Promise<string | null> {
    try {
        return await git(args, cwd);
    } catch (err) {
        if (err instanceof GitError) return null;
        throw err;
    }
}
