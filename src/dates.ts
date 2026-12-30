import { RepoChurnError } from './errors.js';

const DAY = 86_400_000;

const UNITS: Record<string, (d: Date, n: number) => void> = {
    d: (d, n) => d.setUTCDate(d.getUTCDate() - n),
    w: (d, n) => d.setUTCDate(d.getUTCDate() - n * 7),
    m: (d, n) => shiftMonths(d, n),
    y: (d, n) => shiftMonths(d, n * 12),
};

/** Goes back n months, clamping to the last day so 31 March minus one month is not 3 March. */
function shiftMonths(d: Date, n: number): void {
    const day = d.getUTCDate();
    d.setUTCDate(1);
    d.setUTCMonth(d.getUTCMonth() - n);
    const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
    d.setUTCDate(Math.min(day, lastDay));
}

/** Reads "2025-01-31", "90d", "6 months", or "2 weeks ago". Git accepts any text here, so we are stricter. */
export function parseDate(input: string, now = new Date()): Date {
    const text = input.trim().toLowerCase();

    if (/^\d{4}-\d{2}-\d{2}(t[\d:.]+(z|[+-]\d{2}:?\d{2})?)?$/.test(text)) {
        const date = new Date(text.toUpperCase());
        const isRealDay = !Number.isNaN(date.getTime()) && (text.length > 10 || date.toISOString().startsWith(text));
        if (isRealDay) return date;
    }

    const relative = text.match(/^(\d{1,5})\s*(d|days?|w|weeks?|m|mo|months?|y|years?)(\s+ago)?$/);
    if (relative) {
        const date = new Date(now);
        UNITS[relative[2][0]](date, Number(relative[1]));
        if (!Number.isNaN(date.getTime())) return date;
    }

    throw new RepoChurnError(
        `Could not read the date "${input}".`,
        'Use a date like 2025-01-31, or a period like 90d, 6 months or 1y.',
    );
}

/** ISO 8601 week label in UTC, e.g. "2026-W01". The week's Thursday decides the year. */
export function isoWeek(time: number): string {
    const d = new Date(time);
    const thursday = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
    thursday.setUTCDate(thursday.getUTCDate() + 4 - (thursday.getUTCDay() || 7));
    const yearStart = Date.UTC(thursday.getUTCFullYear(), 0, 1);
    const week = Math.ceil(((thursday.getTime() - yearStart) / DAY + 1) / 7);
    return `${thursday.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

/** Every ISO week label from start to end, so quiet weeks show up as gaps instead of vanishing. */
export function weeksBetween(start: number, end: number): string[] {
    const weeks: string[] = [];
    for (let t = start; t <= end; t += 7 * DAY) weeks.push(isoWeek(t));
    const last = isoWeek(end);
    if (weeks.at(-1) !== last) weeks.push(last);
    return weeks;
}

export function ago(iso: string, now = Date.now()): string {
    const days = Math.max(0, Math.floor((now - Date.parse(iso)) / DAY));
    if (days === 0) return 'today';
    if (days < 14) return `${days}d ago`;
    if (days < 60) return `${Math.floor(days / 7)}w ago`;
    if (days < 730) return `${Math.floor(days / 30.44)}mo ago`;
    return `${Math.floor(days / 365.25)}y ago`;
}
