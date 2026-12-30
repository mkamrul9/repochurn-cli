import type { CheckResult } from '../check.js';
import type { Report } from '../types.js';
import { FINDING_TITLES } from './terminal.js';
import { clean, count, day, percent, plural } from './text.js';

const LINK = '[repochurn](https://github.com/mkamrul9/repochurn-cli)';

/** Escapes text from the repository. The entity stops GitHub from notifying "@name" or linking "#12". */
function text(value: string): string {
    return clean(value).replace(/[\\`*_[\]|<>~]/g, '\\$&').replace(/[@#](?=\w)/g, '$&&#8203;');
}

function code(value: string): string {
    const safe = clean(value).replace(/\|/g, '\\|');
    return safe.includes('`') ? `\`\` ${safe} \`\`` : `\`${safe}\``;
}

export function renderMarkdown(report: Report, top: number): string {
    const { target, totals, window, concentration, knowledge, ai } = report;
    let md = `# Churn report: ${text(target.name)}\n\n`;
    md += `${day(window.since)} to ${day(window.until)} · ${plural(totals.commits, 'commit')} · ${plural(totals.contributors, 'person', 'people')} · ${plural(totals.filesChanged, 'file')} changed\n\n`;
    for (const w of report.warnings) md += `> ${text(w)}\n\n`;

    md += '## Hotspots\n\nFiles that change often and are big. Review, test and simplify these first.\n\n';
    md += '| # | File | Heat | Changes | Fixes | Lines | People | Most changes by |\n|--:|---|--:|--:|--:|--:|--:|---|\n';
    for (const f of report.hotspots.slice(0, top)) {
        md += `| ${f.rank} | ${code(f.path)} | ${f.score} | ${count(f.changes)} | ${count(f.fixes)} | ${count(f.lines)} | ${f.authors.length} | ${text(f.authors[0].name)} (${percent(f.authors[0].share)}) |\n`;
    }
    if (concentration) {
        md += `\nThe top ${concentration.files} files are ${percent(concentration.shareOfFiles)} of the source files that changed, but took **${percent(concentration.shareOfChanges)}** of changes and **${percent(concentration.shareOfFixes)}** of bug-fix changes.\n`;
    }

    const hidden = report.coupling.filter((c) => !c.expected).slice(0, top);
    if (hidden.length) {
        md += '\n## Files that change together\n\n| Strength | File | File | Times |\n|--:|---|---|--:|\n';
        for (const c of hidden) md += `| ${percent(c.strength)} | ${code(c.a)} | ${code(c.b)} | ${c.shared} |\n`;
    }

    md += `\n## Knowledge\n\n**Bus factor: ${knowledge.busFactor}**\n`;
    if (knowledge.singleOwner.length) {
        md += '\n| File | Mostly changed by | Changes |\n|---|---|--:|\n';
        for (const f of knowledge.singleOwner.slice(0, top)) md += `| ${code(f.path)} | ${text(f.authors[0].name)} (${percent(f.authors[0].share)}) | ${count(f.changes)} |\n`;
    }

    md += '\n## Contributors\n\n| Name | Commits | Added | Deleted |\n|---|--:|--:|--:|\n';
    for (const c of report.contributors.slice(0, top)) md += `| ${text(c.name)} | ${count(c.commits)} | +${count(c.added)} | -${count(c.deleted)} |\n`;

    if (ai) {
        md += `\n## AI-assisted commits\n\n${plural(ai.commits, 'commit')} (${percent(ai.share)}), counted from commit authors and co-author lines.`;
        if (ai.followUpFixes) md += ` Followed by a bug fix to the same file within 14 days: ${percent(ai.followUpFixes.ai.rate)} of ${count(ai.followUpFixes.ai.changes)} AI-assisted file changes, ${percent(ai.followUpFixes.other.rate)} of ${count(ai.followUpFixes.other.changes)} others.`;
        md += '\n';
    }
    return `${md}\n---\nMade with ${LINK}\n`;
}

const ICONS = { low: '🟢', medium: '🟡', high: '🔴' };
const SHOWN = 10;

/** A pull request comment. The first line lets the GitHub Action find and update its own comment. */
export function renderCheckMarkdown(result: CheckResult): string {
    let md = '<!-- repochurn-check -->\n';
    md += `### ${ICONS[result.level]} Change risk: ${result.level}\n\n`;
    for (const w of result.warnings) md += `> ${text(w)}\n\n`;
    if (result.findings.length === 0) md += 'Nothing stands out in the history of these files.\n';
    for (const f of result.findings.slice(0, SHOWN)) {
        md += `- ${ICONS[f.level]} **${FINDING_TITLES[f.kind]}**${f.file ? ` ${code(f.file)}` : ''}: ${text(f.message)}\n`;
    }
    if (result.findings.length > SHOWN) md += `- and ${result.findings.length - SHOWN} more\n`;
    if (result.reviewers.length) {
        md += `\n**Who knows this code:** ${result.reviewers.map((r) => `${text(r.name)} (${percent(r.share)} of recent work on these files)`).join(', ')}\n`;
    }
    return `${md}\n<sub>Based on commits since ${day(result.since)}. Made with ${LINK}.</sub>\n`;
}
