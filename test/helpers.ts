import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

// Keep the developer's own git settings and the CI environment out of the tests.
Object.assign(process.env, { GIT_CONFIG_GLOBAL: path.join(ROOT, 'test', 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', NO_COLOR: '1' });
delete process.env.GITHUB_BASE_REF;
delete process.env.FORCE_COLOR;

export interface TestCommit {
    daysAgo: number;
    by?: string;
    email?: string;
    message?: string;
    /** Content per path. Null deletes the file. */
    files?: Record<string, string | Buffer | null>;
    renames?: [string, string][];
}

const temporary: string[] = [];
after(() => temporary.forEach((dir) => rmSync(dir, { recursive: true, force: true, maxRetries: 5 })));

export function tempDir(): string {
    const dir = mkdtempSync(path.join(tmpdir(), 'repochurn-test-'));
    temporary.push(dir);
    return dir;
}

export function git(dir: string, ...args: string[]): string {
    return execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

/** Builds a repository from a list of commits in one git process, oldest commit first. */
export function makeRepo(commits: TestCommit[]): string {
    const dir = tempDir();
    git(dir, 'init', '--quiet', '--initial-branch=main');
    const parts: Buffer[] = [];
    const data = (value: string | Buffer) => {
        const content = Buffer.from(value as string);
        parts.push(Buffer.from(`data ${content.length}\n`), content, Buffer.from('\n'));
    };
    const line = (text: string) => parts.push(Buffer.from(`${text}\n`));
    const now = Math.floor(Date.now() / 1000);
    for (const { daysAgo, by = 'Ada', email = `${by.toLowerCase().replace(/\W/g, '')}@example.com`, message = 'change', files = {}, renames = [] } of commits) {
        line('commit refs/heads/main');
        line(`committer ${by} <${email}> ${now - Math.round(daysAgo * 86400)} +0000`);
        data(message);
        for (const [from, to] of renames) line(`R "${from}" "${to}"`);
        for (const [file, content] of Object.entries(files)) {
            if (content === null) line(`D "${file}"`);
            else {
                line(`M 100644 inline "${file}"`);
                data(content);
            }
        }
    }
    execFileSync('git', ['fast-import', '--quiet'], { cwd: dir, input: Buffer.concat(parts) });
    git(dir, 'reset', '--quiet', '--hard', 'main');
    return dir;
}

/** Text with n lines that differ per version, so every version is a real change. */
export const text = (n: number, version: string | number = 0): string => Array.from({ length: n }, (_, i) => `line ${i} v${i === 0 ? version : 0}`).join('\n') + '\n';

export function run(args: string[], cwd: string, env: Record<string, string> = {}): Promise<{ code: number | null; stdout: string; stderr: string }> {
    return new Promise((resolve, reject) => {
        const tsx = import.meta.resolve('tsx');
        const child = spawn(process.execPath, ['--import', tsx, path.join(ROOT, 'src', 'cli.ts'), ...args], { cwd, env: { ...process.env, ...env } });
        let stdout = '';
        let stderr = '';
        child.stdout.setEncoding('utf8').on('data', (d: string) => (stdout += d));
        child.stderr.setEncoding('utf8').on('data', (d: string) => (stderr += d));
        child.on('error', reject).on('close', (code) => resolve({ code, stdout, stderr }));
    });
}
