import chalk from 'chalk';
import type { Backtest } from '../backtest.js';
import type { CheckResult, Level } from '../check.js';
import { ago } from '../dates.js';
import type { Explanation } from '../explain.js';
import type { Ownership, Report } from '../types.js';
import { clean, count, day, percent, plural, shorten, sparkline } from './text.js';

const MAX_WIDTH = 130;
const heading = (title: string, note = '') => `\n  ${chalk.bold(title)}${note ? `  ${chalk.dim(note)}` : ''}\n`;

function heat(score: number): string {
    const filled = Math.max(1, Math.round(score / 12.5));
    const color = score >= 60 ? chalk.red : score >= 30 ? chalk.yellow : chalk.green;
    return color('█'.repeat(filled)) + chalk.dim('░'.repeat(8 - filled)) + String(score).padStart(4);
}

/** Right-aligned columns between a path that takes the remaining width and a free-form last column. */
function table(width: number, header: string[], rows: { path: string; cells: string[]; last: string }[]): string {
    const visible = (s: string) => s.replace(/\u001b\[\d+m/g, '').length;
    const [pathTitle, ...titles] = header;
    const lastTitle = titles.pop()!;
    const widths = titles.map((t, i) => Math.max(t.length, ...rows.map((r) => visible(r.cells[i]))));
    const lastWidth = Math.max(lastTitle.length, ...rows.map((r) => visible(r.last)));
    const room = Math.max(24, width - 4 - widths.reduce((a, w) => a + w + 2, 0) - lastWidth - 2);
    const pathWidth = Math.min(room, Math.max(pathTitle.length, ...rows.map((r) => r.path.length)));
    const pad = (s: string, w: number) => ' '.repeat(Math.max(0, w - visible(s))) + s;
    const line = (path: string, cells: string[], last: string) => `  ${path}  ${cells.map((c, i) => pad(c, widths[i])).join('  ')}  ${last}`.trimEnd();
    return [
        chalk.dim(line(pathTitle.padEnd(pathWidth), titles, lastTitle)),
        ...rows.map((r) => line(chalk.cyan(shorten(r.path, pathWidth).padEnd(pathWidth)), r.cells, r.last)),
    ].join('\n') + '\n';
}

const topOwner = (authors: Ownership[]) => `${shorten(clean(authors[0].name), 24)} ${chalk.dim(percent(authors[0].share))}`;
const warnings = (list: string[]) => list.map((w) => `  ${chalk.yellow('!')} ${w}\n`).join('');

export function renderTerminal(report: Report, top: number, columns = 100): string {
    const width = Math.min(columns, MAX_WIDTH);
    const { target, totals, window, hotspots, knowledge, concentration, activity, ai } = report;
    const shown = hotspots.slice(0, top);
    let out = `\n  ${chalk.bold.cyan(clean(target.name))}  ${chalk.dim(`${clean(target.branch)} · ${day(window.since)} to ${day(window.until)}`)}\n`;
    out += `  ${plural(totals.commits, 'commit')} · ${plural(totals.contributors, 'person', 'people')} · ${plural(totals.filesChanged, 'file')} changed · ` +
        `${chalk.green(`+${count(totals.added)}`)} ${chalk.red(`-${count(totals.deleted)}`)}\n`;
    out += warnings(report.warnings);

    out += heading('HOTSPOTS', 'change often and are big: review, test and simplify these first');
    if (shown.length === 0) out += '  No source files changed in this period. Use --all-files to rank tests, config and docs.\n';
    else {
        out += table(width, ['file', 'heat', 'changes', 'fixes', 'lines', 'people', 'most changes by'], shown.map((f) => ({
            path: clean(f.path),
            cells: [heat(f.score), count(f.changes), f.fixes ? count(f.fixes) : chalk.dim('-'), count(f.lines), count(f.authors.length)],
            last: topOwner(f.authors),
        })));
    }
    if (concentration) {
        const fixes = concentration.shareOfFixes ? ` and ${percent(concentration.shareOfFixes)} of bug-fix changes` : '';
        out += `\n  The top ${concentration.files} files are ${percent(concentration.shareOfFiles)} of the source files that changed, but took ` +
            `${chalk.bold(percent(concentration.shareOfChanges))} of changes${fixes}.\n`;
    }

    const hidden = report.coupling.filter((c) => !c.expected).slice(0, Math.min(top, 5));
    if (hidden.length) {
        out += heading('CHANGE TOGETHER', 'when one of these changes, the other usually has to');
        for (const c of hidden) {
            const half = Math.floor((width - 26) / 2);
            out += `  ${chalk.bold(percent(c.strength).padStart(4))}  ${chalk.cyan(shorten(clean(c.a), half))} ${chalk.dim('+')} ${chalk.cyan(shorten(clean(c.b), half))}  ${chalk.dim(`${c.shared} times`)}\n`;
        }
    }

    out += heading('KNOWLEDGE', knowledge.busFactor ? `bus factor ${knowledge.busFactor}: if ${knowledge.busFactor === 1 ? '1 person' : `${knowledge.busFactor} people`} left, most changed files would have no one who knows them` : '');
    const owned = knowledge.singleOwner.slice(0, Math.min(top, 5));
    for (const f of owned) {
        const end = `${clean(f.authors[0].name)} made ${percent(f.authors[0].share)} of ${count(f.changes)} changes`;
        out += `  ${chalk.cyan(shorten(clean(f.path), Math.max(24, width - end.length - 6)))}  ${chalk.dim(end)}\n`;
    }
    if (owned.length === 0) out += '  No busy file depends on a single person.\n';

    out += heading('ACTIVITY');
    const perWeek = totals.commits / Math.max(1, activity.length);
    out += `  ${chalk.cyan(sparkline(activity.map((a) => a.commits), 60))}  ${chalk.dim(`${perWeek >= 10 ? Math.round(perWeek) : perWeek.toFixed(1)} commits a week`)}\n`;

    if (ai) {
        out += heading('AI-ASSISTED', 'counted from commit authors and co-author lines, so unlabelled use is missed');
        out += `  ${plural(ai.commits, 'commit')} (${percent(ai.share)})`;
        if (ai.followUpFixes) {
            const { ai: assisted, other } = ai.followUpFixes;
            out += `. Followed by a bug fix to the same file within 14 days: ${chalk.bold(percent(assisted.rate))} of ${count(assisted.changes)} AI-assisted file changes, ${chalk.bold(percent(other.rate))} of ${count(other.changes)} others`;
        }
        out += '.\n';
    }
    return out;
}

const LEVEL_STYLE: Record<Level, (s: string) => string> = { low: chalk.green, medium: chalk.yellow, high: chalk.red };
export const FINDING_TITLES = {
    'missing-companion': 'Maybe forgotten',
    hotspot: 'Hotspot',
    'large-change': 'Large change',
    'unfamiliar-file': 'New to you',
} as const;

export function renderCheck(result: CheckResult): string {
    let out = '\n';
    if (result.files.length === 0) return `${out}  Nothing has changed compared with ${clean(result.base)}.\n`;
    out += `  ${chalk.bold('Risk:')} ${LEVEL_STYLE[result.level](chalk.bold(result.level.toUpperCase()))}  ${chalk.dim(`${plural(result.files.length, 'file')} changed compared with ${clean(result.base)}, ${plural(result.codeLines, 'line')} of code`)}\n`;
    out += warnings(result.warnings);
    if (result.findings.length === 0) out += '\n  Nothing stands out in the history of these files.\n';
    for (const f of result.findings) {
        out += `\n  ${LEVEL_STYLE[f.level]('●')} ${chalk.bold(FINDING_TITLES[f.kind])}${f.file ? `  ${chalk.cyan(clean(f.file))}` : ''}\n    ${clean(f.message)}\n`;
    }
    if (result.reviewers.length) {
        out += heading('WHO TO ASK FOR REVIEW');
        for (const r of result.reviewers) {
            const more = r.files.length > 2 ? ` and ${r.files.length - 2} more` : '';
            out += `  ${chalk.bold(clean(r.name))}  ${chalk.dim(`${percent(r.share)} of recent work on these files: ${r.files.slice(0, 2).map(clean).join(', ')}${more}`)}\n`;
        }
    }
    return out;
}

export function renderExplain(e: Explanation, columns = 100): string {
    const { file } = e;
    let out = `\n  ${chalk.bold.cyan(clean(file.path))}\n`;
    out += `  #${count(file.rank)} of ${plural(e.rankedFiles, file.category === 'source' ? 'source file' : 'file')} · ${plural(file.lines, 'line')} · last changed ${ago(file.lastChanged)}\n`;
    out += heading('HISTORY', `since ${day(e.since)}`);
    out += `  ${plural(file.changes, 'change')}, ${plural(file.fixes, 'bug fix', 'bug fixes')}, ${chalk.green(`+${count(file.added)}`)} ${chalk.red(`-${count(file.deleted)}`)}\n`;
    out += `  ${chalk.cyan(sparkline(e.activity.map((a) => a.commits), 60))}\n`;
    out += heading('WHO KNOWS IT');
    for (const a of file.authors.slice(0, 5)) out += `  ${percent(a.share).padStart(4)}  ${clean(a.name)} ${chalk.dim(plural(a.changes, 'change'))}\n`;
    out += heading('USUALLY CHANGES WITH');
    if (e.companions.length === 0) out += '  Nothing in particular.\n';
    for (const c of e.companions) out += `  ${percent(c.strength).padStart(4)}  ${chalk.cyan(clean(c.path))} ${chalk.dim(`${c.shared} times`)}\n`;
    out += heading('RECENT CHANGES');
    for (const c of e.recent) {
        const room = Math.max(30, Math.min(columns, MAX_WIDTH) - 45);
        const subject = c.subject.length > room ? `${clean(c.subject.slice(0, room - 1))}…` : clean(c.subject);
        out += `  ${chalk.yellow(c.sha.slice(0, 8))}  ${chalk.dim(ago(c.date).padEnd(9))} ${c.fix ? chalk.red('fix ') : '    '}${subject}  ${chalk.dim(clean(c.author))}\n`;
    }
    return out;
}

export function renderBacktest(b: Backtest): string {
    let out = `\n  ${chalk.bold.cyan(clean(b.target))}\n`;
    out += `  Ranked ${plural(b.sourceFiles, 'source file')} using only history before ${chalk.bold(day(b.cutoff))}, then looked at the ${plural(b.laterFixes, 'bug-fix change')} made after it.\n\n`;
    out += `  The top ${plural(b.top, 'file')} got ${chalk.bold(percent(b.caught))} of those later fixes.\n`;
    out += `  ${chalk.dim(`They are ${percent(b.shareOfFiles)} of source files and hold ${percent(b.shareOfLines)} of source lines.`)}\n\n`;
    for (const f of b.files) out += `  ${String(f.laterFixes).padStart(4)}  ${chalk.cyan(clean(f.path))}\n`;
    return out;
}

export function renderCompare(reports: Report[]): string {
    const rows: [string, (r: Report) => string][] = [
        ['Commits', (r) => count(r.totals.commits)],
        ['Commits a week', (r) => (r.totals.commits / Math.max(1, r.activity.length)).toFixed(1)],
        ['People', (r) => count(r.totals.contributors)],
        ['Bus factor', (r) => count(r.knowledge.busFactor)],
        ['Lines added', (r) => `+${count(r.totals.added)}`],
        ['Lines deleted', (r) => `-${count(r.totals.deleted)}`],
        ['Source files changed', (r) => count(r.hotspots.length)],
        ['Changes in top 10 files', (r) => (r.concentration ? percent(r.concentration.shareOfChanges) : 'too few files')],
        ['Files changing together', (r) => count(r.coupling.filter((c) => !c.expected).length)],
        ['AI-assisted commits', (r) => (r.ai ? percent(r.ai.share) : 'none labelled')],
        ['Hottest file', (r) => (r.hotspots[0] ? shorten(clean(r.hotspots[0].path), 34) : 'none')],
    ];
    const label = Math.max(...rows.map(([name]) => name.length));
    const line = (cells: string[]) => cells.map((c) => c.padEnd(36)).join('').trimEnd();
    let out = `\n  ${' '.repeat(label)}  ${chalk.bold.cyan(line(reports.map((r) => shorten(clean(r.target.name), 34))))}\n`;
    for (const [name, value] of rows) out += `  ${chalk.dim(name.padEnd(label))}  ${line(reports.map(value))}\n`;
    return out;
}
