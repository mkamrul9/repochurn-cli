import assert from 'node:assert/strict';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { before, describe, it } from 'node:test';
import type { TestCommit } from './helpers.js';
import { makeRepo, run, tempDir, text } from './helpers.js';

describe('command line', { concurrency: 4 }, () => {
    let dir: string;
    before(() => {
        dir = makeRepo([
            ...Array.from({ length: 9 }, (_, v): TestCommit => ({ daysAgo: 30 - v, message: 'fix: bug', files: { 'src/a.ts': text(50, v), 'lib/b.ts': text(20, v) } })),
            { daysAgo: 3, by: '=cmd()', files: { "src/we,'ird.ts": text(5) } },
        ]);
    });

    it('analyses the current folder by default', async () => {
        const { code, stdout, stderr } = await run([], dir);
        assert.equal(code, 0, stderr);
        assert.match(stdout, /HOTSPOTS/);
        assert.match(stdout, /src\/a\.ts\s+█+ 100\s+9\s+9\s+50\s+1\s+Ada 100%/);
        assert.match(stdout, /CHANGE TOGETHER[\s\S]*100%\s+lib\/b\.ts \+ src\/a\.ts\s+9 times/);
    });
    it('prints nothing but JSON to stdout', async () => {
        const { stdout } = await run(['--format', 'json', '--top', '1'], dir);
        const report = JSON.parse(stdout);
        assert.equal(report.schemaVersion, 1);
        assert.equal(report.hotspots.length, 1);
        assert.equal(JSON.parse((await run(['-f', 'json', '-t', '0'], dir)).stdout).hotspots.length, 3);
    });
    it('writes CSV that is safe to open in a spreadsheet', async () => {
        const { stdout } = await run(['-f', 'csv'], dir);
        assert.match(stdout, /^rank,file,/);
        assert.match(stdout, /"src\/we,'ird\.ts",.*,'=cmd\(\),1,/);
    });
    it('picks the format from the file name', async () => {
        const out = tempDir();
        for (const [file, start] of [['r.md', '# Churn report'], ['r.html', '<!doctype html>'], ['r.json', '{'], ['r.txt', '\n  ']]) {
            const { code, stdout } = await run(['analyze', dir, '-o', path.join(out, file)], out);
            assert.equal(code, 0);
            assert.equal(stdout, '');
            assert.ok(readFileSync(path.join(out, file), 'utf8').startsWith(start), file);
        }
    });
    it('reads the config file, and lets flags win', async () => {
        const repo = makeRepo([{ daysAgo: 9, files: { 'src/a.ts': 'a\n', 'lib/b.ts': 'b\n' } }, { daysAgo: 2, files: { 'src/a.ts': 'b\n' } }]);
        writeFileSync(path.join(repo, '.repochurnrc'), '{"format": "json", "exclude": ["lib"], "days": 5}');
        const files = (out: string) => JSON.parse(out).hotspots.map((f: { path: string; changes: number }) => [f.path, f.changes]);
        assert.deepEqual(files((await run([], path.join(repo, 'src'))).stdout), [['src/a.ts', 1]]);
        assert.deepEqual(files((await run(['--days', '30'], repo)).stdout), [['src/a.ts', 2]]);
        writeFileSync(path.join(repo, '.repochurnrc'), '{"tpo": 5}');
        const bad = await run([], repo);
        assert.equal(bad.code, 2);
        assert.match(bad.stderr, /unknown setting "tpo"/);
    });
    it('uses exit code 1 only for a failed check, and 2 for mistakes', async () => {
        const repo = makeRepo(Array.from({ length: 9 }, (_, v): TestCommit => ({ daysAgo: 30 - v, files: { 'a.ts': text(50, v), 'b.ts': text(20, v) } })));
        assert.equal((await run(['check', '--fail-on', 'medium'], repo)).code, 0);
        appendFileSync(path.join(repo, 'a.ts'), 'edit\n');
        assert.equal((await run(['check'], repo)).code, 0);
        const failed = await run(['check', '--fail-on', 'high'], repo);
        assert.equal(failed.code, 1);
        assert.match(failed.stdout, /Maybe forgotten {2}b\.ts/);
        const mistakes = [['--nope'], ['check', '--fail-on', 'low'], ['-f', 'xml'], ['-t', '-1'], ['--since', 'banana'], ['no-such-folder'], ['explain']];
        for (const { code, stderr, args } of await Promise.all(mistakes.map(async (args) => ({ args, ...(await run(args, repo)) })))) {
            assert.equal(code, 2, `${args.join(' ')}: ${stderr}`);
            assert.ok(!/\n\s+at /.test(stderr), `no stack trace for ${args.join(' ')}`);
        }
    });
    it('says so when git refuses a folder that belongs to someone else', async () => {
        const { code, stderr } = await run([], dir, { GIT_TEST_ASSUME_DIFFERENT_OWNER: '1' });
        assert.equal(code, 2);
        assert.match(stderr, /belongs to another user[\s\S]*safe\.directory/);
    });
    it('explains a file, compares and backtests', async () => {
        const [explained, compared, tested, help] = await Promise.all([
            run(['explain', 'a.ts'], path.join(dir, 'src')),
            run(['compare', dir, dir], dir),
            run(['backtest', '--since', '40d'], dir),
            run(['--help'], dir),
        ]);
        assert.match(explained.stdout, /src\/a\.ts\n\s+#1 of 3 source files · 50 lines/);
        assert.match(explained.stdout, /USUALLY CHANGES WITH\s+100% {2}lib\/b\.ts/);
        assert.match(compared.stdout, /Commits\s+10\s+10/);
        assert.match(tested.stdout + tested.stderr, /No bug-fix commits found after the cutoff|later fixes/);
        assert.match(help.stdout, /repochurn check/);
    });
});
