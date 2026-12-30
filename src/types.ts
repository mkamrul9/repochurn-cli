/** One file touched by a commit. */
export interface FileChange {
    /** Path as it is named today: renames are followed back through history. */
    path: string;
    /** Path as it was named in this commit. */
    rawPath: string;
    /** Previous path, when this commit renamed the file. */
    from?: string;
    added: number;
    deleted: number;
    binary: boolean;
}

export interface Commit {
    sha: string;
    author: string;
    email: string;
    /** Commit time in milliseconds since the epoch. */
    time: number;
    subject: string;
    /** Raw `Co-authored-by` trailer values, e.g. "Ada <ada@example.com>". */
    coAuthors: string[];
    files: FileChange[];
}

export type FileCategory = 'source' | 'test' | 'config' | 'docs' | 'other';

export interface Ownership {
    name: string;
    changes: number;
    /** Share of the file's changes, 0 to 1. */
    share: number;
}

export interface FileStats {
    path: string;
    category: FileCategory;
    /** 0 to 100, relative to the top file: changes x sqrt(lines). */
    score: number;
    /** 1 is the hottest file. */
    rank: number;
    /** Commits that touched the file. */
    changes: number;
    /** Commits that touched the file and look like bug fixes. */
    fixes: number;
    added: number;
    deleted: number;
    /** Non-blank lines in the file now. */
    lines: number;
    /** Most active first. */
    authors: Ownership[];
    lastChanged: string;
}

export interface Coupling {
    a: string;
    b: string;
    /** Commits that changed both files. */
    shared: number;
    /** How often a change to one file came with a change to the other, 0 to 1. */
    strength: number;
    /** True for pairs you would expect, such as a file and its own test. */
    expected: boolean;
}

export interface Contributor {
    name: string;
    commits: number;
    added: number;
    deleted: number;
    lastActive: string;
}

export interface FixRate {
    /** File changes old enough to judge. */
    changes: number;
    /** Share of those followed by a bug fix to the same file within 14 days. */
    rate: number;
}

export interface AiStats {
    commits: number;
    share: number;
    /** Null when either group is too small to compare. */
    followUpFixes: { ai: FixRate; other: FixRate } | null;
}

export interface Report {
    schemaVersion: 1;
    target: { name: string; branch: string; commit: string };
    window: { since: string; until: string };
    totals: {
        commits: number;
        contributors: number;
        filesChanged: number;
        added: number;
        deleted: number;
        botCommitsSkipped: number;
    };
    /** How much of the work lands in the ten hottest files. Null when there are too few files to say. */
    concentration: { files: number; shareOfFiles: number; shareOfChanges: number; shareOfFixes: number } | null;
    hotspots: FileStats[];
    coupling: Coupling[];
    knowledge: {
        /** Smallest number of people whose departure leaves most changed files with nobody who knows them. */
        busFactor: number;
        /** Busy files where one person made at least 80% of the changes. */
        singleOwner: FileStats[];
    };
    contributors: Contributor[];
    activity: { week: string; commits: number }[];
    ai: AiStats | null;
    warnings: string[];
}
