#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import chalk from 'chalk';
import { Command, InvalidArgumentError, Option } from 'commander';
import { backtest } from './backtest.js';
import type { Level } from './check.js';
import { check, LEVELS } from './check.js';
import type { Config } from './config.js';
import { loadConfig } from './config.js';
import { RepoChurnError } from './errors.js';
import { explain } from './explain.js';
import { GitError } from './git/exec.js';
import { remoteUrl } from './git/repo.js';
import { analyze } from './load.js';
import { Progress } from './progress.js';
import { renderCsv } from './render/csv.js';
import { renderHtml } from './render/html.js';
import { renderJson } from './render/json.js';
import { renderCheckMarkdown, renderMarkdown } from './render/markdown.js';
import { renderBacktest, renderCheck, renderCompare, renderExplain, renderTerminal } from './render/terminal.js';
import type { Report } from './types.js';

const FORMATS = ['terminal', 'json', 'csv', 'md', 'html'] as const;
type Format = (typeof FORMATS)[number];
const EXTENSIONS: Record<string, Format> = { '.json': 'json', '.csv': 'csv', '.md': 'md', '.html': 'html', '.htm': 'html' };

interface Flags extends Config {
    days?: number;
    ref?: string;
    output?: string;
    open?: boolean;
    staged?: boolean;
}

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
const progress = new Progress();

function wholeNumber(value: string): number {
    if (!/^\d+$/.test(value)) throw new InvalidArgumentError('Use a whole number.');
    return Number(value);
}
function days(value: string): number {
    const n = wholeNumber(value);
    if (n === 0) throw new InvalidArgumentError('Use 1 or more.');
    return n;
}
const list = (value: string, previous: string[] = []) => [...previous, ...splitPatterns(value)];

/** Splits on commas, except inside {a,b}. */
function splitPatterns(value: string): string[] {
    return (value.match(/(?:\{[^}]*\}|[^,])+/g) ?? []).map((s) => s.trim()).filter(Boolean);
}

/** Flags win over the config file. A remote repository does not use the config of the folder you are in. */
function settings(target: string, flags: Flags): Flags {
    const config: Flags = remoteUrl(target) ? {} : loadConfig(target);
    const merged = { ...config, ...flags };
    if (flags.days !== undefined) merged.since = `${flags.days}d`;
    return merged;
}

function oneOf<T extends string>(value: string, allowed: readonly T[], name: string): T {
    if ((allowed as readonly string[]).includes(value)) return value as T;
    throw new RepoChurnError(`"${value}" is not a valid ${name}.`, `Use one of: ${allowed.join(', ')}.`);
}

/** Writes in one go and waits, so output piped to another program is never cut off. */
function print(text: string): Promise<void> {
    return new Promise((resolve, reject) => process.stdout.write(text, (err) => (err ? reject(err) : resolve())));
}

async function emit(text: string, output: string | undefined): Promise<void> {
    progress.stop();
    if (!output) return print(text);
    writeFileSync(output, stripVTControlCharacters(text));
    console.error(`${chalk.green('✔')} Wrote ${path.resolve(output)}`);
}

function render(report: Report, format: Format, top: number): string {
    switch (format) {
        case 'json': return renderJson(report, top);
        case 'csv': return renderCsv(report, top);
        case 'md': return renderMarkdown(report, top);
        case 'html': return renderHtml(report);
        case 'terminal': return renderTerminal(report, top, process.stdout.columns);
    }
}

function openInBrowser(file: string): void {
    const [command, ...args] = { win32: ['explorer.exe'], darwin: ['open'] }[process.platform as string] ?? ['xdg-open'];
    spawn(command, [...args, path.resolve(file)], { stdio: 'ignore', detached: true })
        .on('error', () => console.error(`Could not open a browser. Open ${path.resolve(file)} yourself.`))
        .unref();
}

const program = new Command()
    .name('repochurn')
    .description('Find the files that cost you the most, and what you forgot to change.')
    .version(version)
    .exitOverride()
    .showHelpAfterError('Run with --help to see the options.')
    .addHelpText('after', `
Examples:
  $ repochurn                         hotspots in the current repository
  $ repochurn check                   is this branch risky, and who should review it?
  $ repochurn explain src/app.ts      everything the history says about one file
  $ repochurn report --open           interactive page for the browser
  $ repochurn facebook/react          any GitHub repository, no token needed
`);

function withStart(command: Command, normally: string): Command {
    return command
        .option('-s, --since <date>', `start of the period: 2025-01-31, 90d, 6 months, 1y (default: ${normally})`)
        .addOption(new Option('-d, --days <number>', 'same as --since <number>d').argParser(days));
}
function withWindow(command: Command, normally = '12 months, or 90 days for a remote repository'): Command {
    return withStart(command, normally).option('-u, --until <date>', 'end of the period (default: now)');
}
function withFilters(command: Command): Command {
    return command
        .option('-i, --include <patterns>', 'only these files, for example "src/**,lib/**"', list)
        .option('-e, --exclude <patterns>', 'leave these files out, for example "docs,**/*.gen.ts"', list)
        .option('--no-default-excludes', 'keep lockfiles, build output and vendored code')
        .option('--include-bots', 'count commits by bots such as Dependabot');
}
/** Commander turns "--no-x" into a default of true, which would override the config file. */
function dropDefaults(command: Command): Flags {
    const flags = command.opts<Flags>();
    return Object.fromEntries(Object.entries(flags).filter(([key]) => command.getOptionValueSource(key) !== 'default'));
}

withFilters(withWindow(program.command('analyze', { isDefault: true })))
    .description('rank hotspots, linked files and knowledge risks (default command)')
    .argument('[target]', 'a folder, a GitHub repository like vercel/next.js, or a git URL', '.')
    .option('-r, --ref <ref>', 'branch, tag or commit to analyse')
    .option('-t, --top <number>', 'how many files to list, 0 for all (default: 10)', wholeNumber)
    .option('-a, --all-files', 'rank tests, config and docs too, not only source files')
    .option('-f, --format <type>', `${FORMATS.join(', ')} (default: terminal, or the type of the --output file)`)
    .option('-o, --output <file>', 'write to a file')
    .addOption(new Option('--no-spinner').hideHelp())
    .action(async (target: string, _flags: Flags, command: Command) => {
        const flags = settings(target, dropDefaults(command));
        const fromName = flags.output ? EXTENSIONS[path.extname(flags.output).toLowerCase()] : undefined;
        const explicit = command.getOptionValueSource('format') === 'cli';
        const format = oneOf((explicit ? flags.format : fromName ?? flags.format) ?? 'terminal', FORMATS, 'format');
        const report = await analyze(target, { ...flags, onProgress: progress.update });
        await emit(render(report, format, (flags.top ?? 10) || Infinity), flags.output);
    });

withStart(program.command('check'), '12 months')
    .description('check this branch before you merge: forgotten files, risky files, reviewers')
    .argument('[base]', 'branch or commit to compare with (default: the main branch)')
    .option('--staged', 'check only staged changes, for a pre-commit hook')
    .option('--fail-on <level>', 'exit with code 1 at this risk level: medium, high')
    .option('-f, --format <type>', 'terminal, json, md', 'terminal')
    .option('-o, --output <file>', 'write to a file')
    .action(async (base: string | undefined, flags: Flags, command: Command) => {
        // These settings are meant for reports, so the config file does not apply them here.
        const { format: _format, include: _include, until: _until, ...merged } = settings('.', dropDefaults(command));
        const format = oneOf(flags.format!, ['terminal', 'json', 'md'], 'format');
        const failOn = merged.failOn && oneOf<Level>(merged.failOn, ['medium', 'high'], 'risk level');
        const result = await check('.', { ...merged, base, onProgress: progress.update });
        const text = { terminal: () => renderCheck(result), json: () => JSON.stringify(result, null, 2) + '\n', md: () => renderCheckMarkdown(result) }[format]();
        await emit(text, merged.output);
        if (failOn && LEVELS.indexOf(result.level) >= LEVELS.indexOf(failOn)) process.exitCode = 1;
    });

withWindow(program.command('explain'), '12 months')
    .description('show the history of one file: owners, linked files, recent changes')
    .argument('<file>', 'path to the file')
    .option('--json', 'print JSON')
    .action(async (file: string, flags: Flags & { json?: boolean }, command: Command) => {
        const { since, until } = settings(file, dropDefaults(command));
        const result = await explain(file, { since, until, onProgress: progress.update });
        await emit(flags.json ? JSON.stringify(result, null, 2) + '\n' : renderExplain(result, process.stdout.columns), undefined);
    });

withFilters(withWindow(program.command('report')))
    .description('write an interactive HTML page you can share')
    .argument('[target]', 'a folder, a GitHub repository or a git URL', '.')
    .option('-r, --ref <ref>', 'branch, tag or commit to analyse')
    .option('-a, --all-files', 'include tests, config and docs, not only source files')
    .option('-o, --output <file>', 'where to write it', 'repochurn-report.html')
    .option('--open', 'open it in the browser')
    .action(async (target: string, { output }: Flags, command: Command) => {
        const flags = settings(target, dropDefaults(command));
        const report = await analyze(target, { ...flags, onProgress: progress.update });
        await emit(renderHtml(report), output);
        if (flags.open) openInBrowser(output!);
    });

withFilters(withWindow(program.command('compare'), '90 days'))
    .description('compare two repositories side by side')
    .argument('<first>', 'a folder, a GitHub repository or a git URL')
    .argument('<second>', 'the one to compare it with')
    .option('--json', 'print JSON')
    .addOption(new Option('--no-spinner').hideHelp())
    .action(async (first: string, second: string, flags: Flags & { json?: boolean }, command: Command) => {
        const { days: n, since = n === undefined ? '90d' : `${n}d`, ...rest } = dropDefaults(command);
        const reports: Report[] = [];
        for (const target of [first, second]) reports.push(await analyze(target, { ...rest, since, onProgress: progress.update }));
        await emit(flags.json ? `[${reports.map((r) => renderJson(r, 10).trim()).join(',\n')}]\n` : renderCompare(reports), undefined);
    });

withFilters(withWindow(program.command('backtest'), '2 years'))
    .description('test the ranking on your own past: did the hotspots get the later bug fixes?')
    .argument('[target]', 'a folder, a GitHub repository or a git URL', '.')
    .option('-t, --top <number>', 'how many top files to test', days, 10)
    .option('--json', 'print JSON')
    .action(async (target: string, flags: Flags & { json?: boolean }, command: Command) => {
        const merged = { since: '2y', ...settings(target, dropDefaults(command)), top: flags.top };
        const result = await backtest(target, { ...merged, onProgress: progress.update });
        await emit(flags.json ? JSON.stringify(result, null, 2) + '\n' : renderBacktest(result), undefined);
    });

process.on('SIGINT', () => {
    progress.stop();
    process.exit(130); // runs the exit handlers that delete temporary clones
});
// A closed pipe, as in "repochurn | head", is not an error.
process.stdout.on('error', (err: NodeJS.ErrnoException) => process.exit(err.code === 'EPIPE' ? 0 : 2));

try {
    await program.parseAsync();
} catch (err) {
    progress.stop();
    const { code, exitCode } = err as { code?: string; exitCode?: number };
    if (code?.startsWith('commander.')) process.exitCode = exitCode === 0 ? 0 : 2;
    else {
        const known = err instanceof RepoChurnError || err instanceof GitError;
        console.error(`${chalk.red('✖')} ${known ? err.message : `Something went wrong. ${(err as Error).stack}`}`);
        if (err instanceof RepoChurnError && err.hint) console.error(`  ${err.hint}`);
        process.exitCode = 2;
    }
}
