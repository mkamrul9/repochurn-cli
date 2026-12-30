import { readFileSync } from 'node:fs';
import type { Report } from '../types.js';

const TEMPLATE = new URL('../../assets/report.html', import.meta.url);
const MAX_FILES = 2000;
const MAX_ROWS = 200;

/** One self-contained page: no network requests, so it can be mailed, attached to a build or opened offline. */
export function renderHtml(report: Report): string {
    const data = {
        ...report,
        rankedFiles: report.hotspots.length,
        hotspots: report.hotspots.slice(0, MAX_FILES).map((f) => ({ ...f, authors: f.authors.slice(0, 5), people: f.authors.length })),
        coupling: report.coupling.slice(0, MAX_ROWS),
        knowledge: { busFactor: report.knowledge.busFactor },
        contributors: report.contributors.slice(0, MAX_ROWS),
    };
    // "<" is escaped so that no file or author name can close the script element.
    const json = JSON.stringify(data).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
    return readFileSync(TEMPLATE, 'utf8').replace('/*REPORT_DATA*/', () => json);
}
