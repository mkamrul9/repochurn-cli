import assert from 'node:assert/strict';
import { appendFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { check, renderCheckMarkdown } from '../src/index.js';
import type { TestCommit } from './helpers.js';
import { git, makeRepo, tempDir, text } from './helpers.js';

/** schema.ts and client.ts always change together, Grace owns billing.ts, and there are enough quiet files to rank against. */
function project(): string {
    const quiet = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`quiet/${i}.ts`, text(10)]));
    return makeRepo([
        { daysAgo: 60, by: 'Ada', files: quiet },
        ...Array.from({ length: 9 }, (_, v): TestCommit => ({ daysAgo: 50 - v, by: 'Ada', message: v % 2 ? 'fix: bug' : 'feat', files: { 'api/schema.ts': text(80, v), 'web/client.ts': text(60, v) } })),
        ...Array.from({ length: 6 }, (_, v): TestCommit => ({ daysAgo: 30 - v, by: 'Grace', files: { 'src/billing.ts': text(5, v), 'src/billing.test.ts': text(5, v) } })),
        ...Array.from({ length: 3 }, (_, v): TestCommit => ({ daysAgo: 20 - v, by: 'Test User', email: 'test@example.com', files: { 'api/schema.ts': text(80, `t${v}`), 'web/client.ts': text(60, `t${v}`) } })),
    ]);
}
const edit = (dir: string, file: string, content = '// edit\n') => appendFileSync(path.join(dir, file), content);
const kinds = (r: { findings: { kind: string; file: string }[] }) => r.findings.map((f) => `${f.kind} ${f.file}`.trim());

// Each test has its own repository, so they can overlap. Mostly they wait for git.
describe('check', { concurrency: 4 }, () => {
    it('points out a forgotten file, a hotspot and who should review', async () => {
        const dir = project();
        edit(dir, 'api/schema.ts');
        const result = await check(dir);
        assert.deepEqual(kinds(result), ['missing-companion web/client.ts', 'hotspot api/schema.ts']);
        assert.equal(result.level, 'high');
        assert.match(result.findings[0].message, /100% of changes to api\/schema\.ts also changed it \(12 times\)/);
        assert.deepEqual(result.reviewers.map((r) => r.name), ['Ada']); // not the person making the change
        assert.equal(result.base, 'main');
    });

    it('stays quiet once the companion is included, or when only a test changed', async () => {
        const dir = project();
        edit(dir, 'src/billing.test.ts');
        assert.ok(!kinds(await check(dir)).some((k) => k.startsWith('missing')));
        edit(dir, 'api/schema.ts');
        edit(dir, 'web/client.ts');
        assert.ok(!kinds(await check(dir)).some((k) => k.startsWith('missing')));
    });

    it('judges a branch by the history before it, and follows renames', async () => {
        const dir = project();
        git(dir, 'switch', '--quiet', '-c', 'feature');
        git(dir, 'mv', 'src/billing.ts', 'src/payments.ts');
        git(dir, 'commit', '--quiet', '-m', 'rename');
        const result = await check(dir);
        assert.deepEqual(result.files.map((f) => [f.path, f.changes]), [['src/payments.ts', 6]]);
        assert.deepEqual(kinds(result), ['missing-companion src/billing.test.ts', 'hotspot src/payments.ts', 'unfamiliar-file src/payments.ts']);
        assert.match(result.findings[2].message, /Grace made 100%/);
        assert.deepEqual(result.reviewers, [{ name: 'Grace', files: ['src/payments.ts'], share: 1 }]);
    });

    it('flags large changes by lines of code, not lockfiles or docs', async () => {
        const dir = project();
        writeFileSync(path.join(dir, 'quiet/1.ts'), text(600, 'new'));
        writeFileSync(path.join(dir, 'NOTES.md'), text(5000));
        git(dir, 'add', '.');
        const result = await check(dir);
        assert.deepEqual(kinds(result), ['large-change']);
        assert.equal(result.level, 'medium');
        writeFileSync(path.join(dir, 'quiet/2.ts'), text(1200, 'new'));
        assert.equal((await check(dir)).level, 'high');
    });

    it('can look at staged changes only', async () => {
        const dir = project();
        edit(dir, 'api/schema.ts');
        assert.deepEqual((await check(dir, { staged: true })).files, []);
        edit(dir, 'quiet/3.ts');
        git(dir, 'add', 'quiet/3.ts');
        const result = await check(dir, { staged: true });
        assert.deepEqual(result.files.map((f) => f.path), ['quiet/3.ts']);
        assert.equal(result.level, 'low');
    });

    it('works from a subfolder and with an explicit base', async () => {
        const dir = project();
        const result = await check(path.join(dir, 'web'), { base: 'HEAD~1' });
        assert.deepEqual(result.files.map((f) => f.path).sort(), ['api/schema.ts', 'web/client.ts']);
        await assert.rejects(check(dir, { base: 'nope' }), /Could not find "nope"/);
    });

    it('says what to do when there is nothing to compare with', async () => {
        const dir = project();
        git(dir, 'branch', '-m', 'trunk');
        await assert.rejects(check(dir), /Could not tell which branch/);
        const other = tempDir();
        git(other, 'init', '--quiet', '--initial-branch=main');
        git(other, 'commit', '--quiet', '--allow-empty', '-m', 'unrelated');
        git(dir, 'fetch', '--quiet', other, 'main:main');
        await assert.rejects(check(dir), /no shared history/);
    });

    it('writes a comment that notifies nobody and links no issue', async () => {
        const dir = project();
        edit(dir, 'api/schema.ts');
        const result = await check(dir);
        result.reviewers[0].name = '@octocat #1 [x](http://evil) <img>';
        const md = renderCheckMarkdown(result);
        assert.ok(md.startsWith('<!-- repochurn-check -->\n'));
        assert.ok(!/@octocat|#1\b|<img>/.test(md));
        assert.ok(md.includes('\\[x\\]'));
    });
});
