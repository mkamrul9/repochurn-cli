import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { RepoChurnError } from './errors.js';

export interface Config {
    since?: string;
    until?: string;
    top?: number;
    format?: string;
    include?: string[];
    exclude?: string[];
    allFiles?: boolean;
    includeBots?: boolean;
    defaultExcludes?: boolean;
    failOn?: string;
}

const TYPES: Record<keyof Config, 'string' | 'number' | 'boolean' | 'list'> = {
    since: 'string', until: 'string', top: 'number', format: 'string', include: 'list', exclude: 'list',
    allFiles: 'boolean', includeBots: 'boolean', defaultExcludes: 'boolean', failOn: 'string',
};
const NAMES = ['.repochurnrc', '.repochurnrc.json'];

/** Finds the nearest config file, looking no further up than the repository root. */
export function loadConfig(from: string): Config {
    if (!existsSync(from)) return {};
    let dir = path.resolve(statSync(from).isDirectory() ? from : path.dirname(from));
    for (;;) {
        for (const name of NAMES) {
            const file = path.join(dir, name);
            if (existsSync(file)) return parseConfig(readFileSync(file, 'utf8'), file);
        }
        const parent = path.dirname(dir);
        if (existsSync(path.join(dir, '.git')) || parent === dir) return {};
        dir = parent;
    }
}

export function parseConfig(text: string, file: string): Config {
    const fail = (problem: string): never => {
        throw new RepoChurnError(`${file}: ${problem}`, `Known settings: ${Object.keys(TYPES).join(', ')}.`);
    };
    let raw: unknown;
    try {
        raw = JSON.parse(text.replace(/^\uFEFF/, ''));
    } catch (err) {
        return fail(`not valid JSON. ${(err as Error).message}`);
    }
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return fail('should contain a JSON object.');

    // Settings from version 2 that still have a meaning.
    const { days, noSpinner: _, ...settings } = raw as Record<string, unknown>;
    if (days !== undefined && settings.since === undefined) settings.since = `${days}d`;

    for (const [key, value] of Object.entries(settings)) {
        if (!Object.hasOwn(TYPES, key)) fail(`unknown setting "${key}".`);
        const type = TYPES[key as keyof Config];
        const ok = type === 'list' ? Array.isArray(value) && value.every((v) => typeof v === 'string') : typeof value === type;
        if (!ok) fail(`"${key}" should be ${type === 'list' ? 'a list of text values' : `a ${type}`}.`);
    }
    return settings as Config;
}
