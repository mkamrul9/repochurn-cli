import type { Report } from '../types.js';

/** Quotes a value. Text a spreadsheet would run as a formula gets a leading apostrophe. */
function cell(value: string | number): string {
    if (typeof value === 'number') return String(value);
    const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
    return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function renderCsv(report: Report, top: number): string {
    const rows: (string | number)[][] = [
        ['rank', 'file', 'category', 'score', 'changes', 'fixes', 'lines', 'added', 'deleted', 'people', 'top_author', 'top_author_share', 'last_changed'],
        ...report.hotspots.slice(0, top).map((f) => [
            f.rank, f.path, f.category, f.score, f.changes, f.fixes, f.lines, f.added, f.deleted,
            f.authors.length, f.authors[0].name, Number(f.authors[0].share.toFixed(3)), f.lastChanged,
        ]),
    ];
    return rows.map((r) => r.map(cell).join(',')).join('\n') + '\n';
}
