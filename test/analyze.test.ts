import assert from 'node:assert/strict';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { analyze, backtest, explain, renderHtml } from '../src/index.js';
import type { TestCommit } from './helpers.js';
import { git, makeRepo, tempDir, text } from './helpers.js';

const paths = (list: { path: string }[]) => list.map((f) => f.path);

// Each test has its own repository, so they can overlap. Mostly they wait for git.
describe('analyze', { concurrency: 4 }, () => {
    it('ranks by changes and size, and counts added and deleted lines once', async () => {
        const dir = makeRepo([
            { daysAgo: 40, files: { 'src/big.ts': text(400), 'src/small.ts': text(4), 'src/idle.ts': text(900) } },
            ...[30, 20, 10].map((daysAgo, i): TestCommit => ({ daysAgo, message: i ? 'fix: crash' : 'feat', files: { 'src/big.ts': text(400, i + 1), 'src/small.ts': text(4, i + 1) } })),
        ]);
        const report = await analyze(dir, { since: '35d' });
        assert.deepEqual(paths(report.hotspots), ['src/big.ts', 'src/small.ts']);
        const [big] = report.hotspots;
        assert.deepEqual([big.score, big.rank, big.changes, big.fixes, big.lines, big.added, big.deleted], [100, 1, 3, 2, 400, 3, 3]);
        assert.deepEqual([report.totals.commits, report.totals.added, report.totals.deleted], [3, 6, 6]);
        assert.equal(report.activity.reduce((n, w) => n + w.commits, 0), 3);
    });

    it('follows renames, even through swaps and odd names', async () => {
        const dir = makeRepo([
            { daysAgo: 9, files: { 'old name.ts': text(20), 'x.ts': text(30, 'x'), 'y.ts': `${text(30, 'y')}only in y\n`.repeat(2) } },
            { daysAgo: 8, files: { 'old name.ts': text(20, 1) } },
            { daysAgo: 7, renames: [['old name.ts', 'src/número.ts']] },
            { daysAgo: 6, renames: [['src/número.ts', 'src/数.ts']] },
            { daysAgo: 5, renames: [['x.ts', 'tmp'], ['y.ts', 'x.ts'], ['tmp', 'y.ts']] },
            { daysAgo: 4, files: { 'src/数.ts': text(20, 2) } },
        ]);
        const { hotspots } = await analyze(dir);
        assert.equal(hotspots.find((f) => f.path === 'src/数.ts')?.changes, 5);
        assert.ok(!paths(hotspots).includes('old name.ts'));
        const { recent, file } = await explain(path.join(dir, 'src', '数.ts'));
        assert.equal(file.changes, 5);
        assert.equal(recent.length, 5);
    });

    it('leaves out files that are gone, binary, generated or excluded', async () => {
        const dir = makeRepo([
            {
                daysAgo: 5,
                files: {
                    'a.ts': 'a\n', 'gone.ts': 'x\n', 'blob.ts': Buffer.from([0, 1, 2]), 'gen.ts': '// @generated\nx\n', 'package-lock.json': '{}\n',
                    'dist/out.js': 'x\n', 'vendor/lib.go': 'x\n', 'a.test.ts': 't\n', 'README.md': '# hi\n',
                },
            },
            { daysAgo: 4, files: { 'gone.ts': null } },
        ]);
        assert.deepEqual(paths((await analyze(dir)).hotspots), ['a.ts']);
        assert.deepEqual(paths((await analyze(dir, { allFiles: true })).hotspots).sort(), ['README.md', 'a.test.ts', 'a.ts']);
        assert.ok(paths((await analyze(dir, { defaultExcludes: false })).hotspots).includes('dist/out.js'));
        await assert.rejects(analyze(dir, { exclude: ['*'] }), /No commits to analyse/);
        assert.deepEqual(paths((await analyze(dir, { allFiles: true, include: ['*.md'] })).hotspots), ['README.md']);
    });

    it('merges identities, skips bots and honours .git-blame-ignore-revs', async () => {
        const dir = makeRepo([
            { daysAgo: 9, by: 'Ada Lovelace', email: 'ada@work.com', files: { 'a.ts': text(5) } },
            { daysAgo: 8, by: 'Ada Lovelace', email: 'ada@home.com', files: { 'a.ts': text(5, 1) } },
            { daysAgo: 7, by: 'ada', email: 'ada@home.com', files: { 'a.ts': text(5, 2) } },
            { daysAgo: 6, by: 'dependabot[bot]', files: { 'a.ts': text(5, 3) } },
            { daysAgo: 5, by: 'Reformatter', files: { 'a.ts': text(5, 4) } },
        ]);
        writeFileSync(path.join(dir, '.git-blame-ignore-revs'), `# prettier\n${git(dir, 'rev-parse', 'HEAD')} # all files\n`);
        git(dir, 'add', '.');
        git(dir, 'commit', '--quiet', '-m', 'ignore reformatting');

        const report = await analyze(dir);
        assert.deepEqual(report.hotspots[0].authors, [{ name: 'Ada Lovelace', changes: 3, share: 1 }]);
        assert.equal(report.totals.botCommitsSkipped, 1);
        assert.equal((await analyze(dir, { includeBots: true })).hotspots[0].changes, 4);
    });

    it('finds files that change together, but not through huge commits', async () => {
        const many = (v: number) => Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`bulk/${i}.ts`, text(3, v)]));
        const dir = makeRepo([
            ...[1, 2, 3, 4, 5, 6].map((v): TestCommit => ({ daysAgo: 20 - v, files: { 'api/schema.ts': text(5, v), 'web/client.ts': text(5, v), 'web/client.test.ts': text(5, v) } })),
            { daysAgo: 9, files: { 'web/client.ts': text(5, 'solo') } },
            ...[1, 2, 3, 4, 5, 6].map((v): TestCommit => ({ daysAgo: 8 - v, files: many(v) })),
        ]);
        const { coupling } = await analyze(dir);
        assert.ok(coupling.every((c) => !c.a.startsWith('bulk/')));
        assert.deepEqual(coupling.find((c) => c.a === 'api/schema.ts' && c.b === 'web/client.ts'), { a: 'api/schema.ts', b: 'web/client.ts', shared: 6, strength: 1, expected: false });
        assert.equal(coupling.find((c) => c.a === 'web/client.test.ts')?.expected, true);
    });

    it('compares follow-up fixes of AI-assisted and other changes', async () => {
        const commits: TestCommit[] = [];
        for (let i = 0; i < 35; i++) {
            const daysAgo = 300 - i * 6;
            commits.push({ daysAgo, message: 'feat: x\n\nCo-authored-by: Claude <noreply@anthropic.com>', files: { [`ai${i}.ts`]: text(5) } });
            commits.push({ daysAgo: daysAgo - 1, files: { [`own${i}.ts`]: text(5) } });
            if (i < 7) commits.push({ daysAgo: daysAgo - 2, message: 'fix: bug', files: { [`ai${i}.ts`]: text(5, 1) } });
            if (i === 0) commits.push({ daysAgo: daysAgo - 30, message: 'fix: much later', files: { 'own0.ts': text(5, 1) } });
        }
        const { ai } = await analyze(makeRepo(commits.sort((a, b) => b.daysAgo - a.daysAgo)));
        assert.equal(ai?.commits, 35);
        assert.deepEqual(ai?.followUpFixes, { ai: { changes: 35, rate: 0.2 }, other: { changes: 35, rate: 0 } });
        assert.equal((await analyze(makeRepo([{ daysAgo: 1, files: { 'a.ts': 'a\n' } }]))).ai, null);
    });

    it('analyses a subfolder on its own', async () => {
        const dir = makeRepo([{ daysAgo: 2, files: { 'web/a.ts': 'a\n', 'api/b.ts': 'b\n' } }]);
        const report = await analyze(path.join(dir, 'web'));
        assert.deepEqual(paths(report.hotspots), ['web/a.ts']);
        assert.ok(report.target.name.endsWith('/web'));
    });

    it('clones only the window, ignores the cut-off commit and cleans up', async () => {
        const dir = makeRepo([
            { daysAgo: 300, files: { 'old.ts': text(5) } },
            { daysAgo: 200, files: { 'old.ts': text(5, 1) } },
            { daysAgo: 20, files: { 'old.ts': text(5, 2) } },
            { daysAgo: 10, files: { 'old.ts': text(5, 3) } },
        ]);
        const clones = () => readdirSync(tmpdir()).filter((n) => /^repochurn-(?!test)/.test(n)).length;
        const before = clones();
        const url = pathToFileURL(dir).href;
        const report = await analyze(url, { since: '30d' });
        // The oldest commit of a shallow clone looks as if it added everything, so it must not count as 5 new lines.
        assert.ok(report.totals.added <= 2 && report.hotspots[0].changes <= 2, JSON.stringify(report.totals));
        assert.deepEqual(report.warnings, []);
        await assert.rejects(analyze(url, { since: '1d' }), /No commits to analyse/);
        assert.equal(clones(), before);
    });

    it('warns about a local shallow clone', async () => {
        const dir = makeRepo([1, 2, 3].map((v): TestCommit => ({ daysAgo: 9 - v, files: { 'a.ts': text(5, v) } })));
        const copy = path.join(tempDir(), 'copy');
        git(dir, 'clone', '--quiet', '--depth=2', pathToFileURL(dir).href, copy);
        const report = await analyze(copy);
        assert.match(report.warnings[0], /shallow clone/);
        assert.equal(report.hotspots[0].changes, 1);
    });

    it('explains problems with the target', async () => {
        const empty = tempDir();
        await assert.rejects(analyze(empty), /is not a git repository/);
        await assert.rejects(analyze(path.join(empty, 'nope')), /is not a folder/);
        git(empty, 'init', '--quiet');
        await assert.rejects(analyze(empty), /no commits yet/);
        const dir = makeRepo([{ daysAgo: 1, files: { 'a.ts': 'a\n' } }]);
        await assert.rejects(analyze(dir, { ref: '--output=x' }), /Could not find "--output=x"/);
        await assert.rejects(analyze(dir, { since: '2025-01-01', until: '2024-01-01' }), /before its end/);
        await assert.rejects(explain(path.join(dir, 'missing.ts')), /not a file in the last commit/);
        assert.ok(!existsSync(path.join(dir, 'x')));
    });

    it('backtests with only the history that was known at the time', async () => {
        const dir = makeRepo([
            { daysAgo: 95, files: { 'hot.ts': text(50), 'cold.ts': text(50), 'later.ts': text(50) } },
            ...[90, 80, 70].map((daysAgo, i): TestCommit => ({ daysAgo, files: { 'hot.ts': text(50, i + 1) } })),
            { daysAgo: 45, renames: [['hot.ts', 'src/hot.ts']] },
            { daysAgo: 30, message: 'fix: a', files: { 'src/hot.ts': text(50, 'a') } },
            { daysAgo: 20, message: 'fix: b', files: { 'src/hot.ts': text(50, 'b') } },
            { daysAgo: 15, message: 'fix: c', files: { 'later.ts': text(50, 'c') } },
            ...[9, 8, 7, 6, 5].map((daysAgo, i): TestCommit => ({ daysAgo, files: { 'later.ts': text(50, i + 9) } })),
        ]);
        const result = await backtest(dir, { since: '100d', top: 1 });
        assert.deepEqual(result.files, [{ path: 'src/hot.ts', laterFixes: 2 }]);
        assert.equal(result.laterFixes, 3);
        assert.equal(result.caught.toFixed(2), '0.67');
        assert.equal(result.shareOfFiles.toFixed(2), '0.33');
        await assert.rejects(backtest(makeRepo([{ daysAgo: 1, files: { 'a.ts': 'a\n' } }])), /Not enough history/);
    });

    it('keeps repository text from running as code in the HTML report', async () => {
        const evil = '</script><img src=x onerror=alert(1)>';
        const dir = makeRepo([{ daysAgo: 1, files: { 'a.ts': 'a\n' } }]);
        const report = await analyze(dir);
        report.hotspots[0].authors[0].name = evil;
        report.target.name = '$& $1';
        const html = renderHtml(report);
        assert.ok(!html.includes(evil));
        const json = html.match(/<script type="application\/json" id="data">([\s\S]*?)<\/script>/)![1];
        assert.equal(JSON.parse(json).hotspots[0].authors[0].name, evil);
        assert.equal(JSON.parse(json).target.name, '$& $1');
        assert.ok(!/(src|href)="https?:(?!\/\/github\.com\/mkamrul9)/.test(html), 'loads nothing from the network');
    });
});
