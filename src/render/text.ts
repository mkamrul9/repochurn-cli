/** Removes control characters, so names from an untrusted repository cannot send escape codes to the terminal. */
export function clean(text: string): string {
    return text.replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '\ufffd');
}

export const count = (n: number): string => n.toLocaleString('en');
export const percent = (n: number): string => (n > 0 && n < 0.01 ? '<1%' : `${Math.round(n * 100)}%`);
export const plural = (n: number, one: string, many = `${one}s`): string => `${count(n)} ${n === 1 ? one : many}`;

export function day(iso: string): string {
    return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

/** Shortens a path from the middle, because its start and end say the most. */
export function shorten(path: string, width: number): string {
    if (path.length <= width) return path;
    const tail = Math.ceil((width - 1) * 0.7);
    return `${path.slice(0, width - 1 - tail)}…${path.slice(-tail)}`;
}

export function sparkline(values: number[], width: number): string {
    const size = Math.max(1, Math.ceil(values.length / width));
    const groups: number[] = [];
    for (let i = 0; i < values.length; i += size) groups.push(values.slice(i, i + size).reduce((a, b) => a + b, 0));
    const max = Math.max(...groups, 1);
    return groups.map((v) => (v === 0 ? '·' : '▁▂▃▄▅▆▇█'[Math.ceil((v / max) * 8) - 1])).join('');
}
