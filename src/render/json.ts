import type { Report } from '../types.js';

export function renderJson(report: Report, top: number): string {
    const { knowledge } = report;
    const trimmed: Report = {
        ...report,
        hotspots: report.hotspots.slice(0, top),
        coupling: report.coupling.slice(0, top),
        knowledge: { ...knowledge, singleOwner: knowledge.singleOwner.slice(0, top) },
        contributors: report.contributors.slice(0, top),
    };
    return JSON.stringify(trimmed, null, 2) + '\n';
}
