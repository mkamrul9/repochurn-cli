import type { Commit } from '../types.js';

// Matched on email, or on names that cannot be a person's. "Claude" alone is a real first name.
const AI_EMAIL = /@(anthropic\.com|cursor\.(com|sh)|openai\.com|aider\.chat|devin\.ai|windsurf\.com|ampcode\.com)$|(^|\+)copilot@users\.noreply\.github\.com$/i;
const AI_NAME = /^(github )?copilot\b|\(aider\)|^cursor ?agent|^(devin-ai-integration|google-labs-jules|gemini-code-assist|chatgpt-codex-connector|claude|codex)\[bot\]/i;

const isAi = (name: string, email: string) => AI_EMAIL.test(email) || AI_NAME.test(name);

/** True when the author or a co-author trailer names an AI coding tool. */
export function isAiAssisted(commit: Pick<Commit, 'author' | 'email' | 'coAuthors'>): boolean {
    if (isAi(commit.author, commit.email)) return true;
    return commit.coAuthors.some((trailer) => {
        const [, name = trailer, email = ''] = trailer.match(/^(.*?)\s*<([^>]*)>/) ?? [];
        return isAi(name.trim(), email);
    });
}

export function isBot(name: string, email = ''): boolean {
    return /\[bot\]/i.test(name) || /\[bot\]@/i.test(email) || /^(dependabot|renovate|greenkeeper|github-actions|semantic-release-bot)\b/i.test(name);
}

const FIX = /\b(fix(e[sd]|ing)?|bug(s|fix(es)?)?|hotfix|regression|crash(es|ed|ing)?|broken|revert(s|ed)?)\b/i;
// "fix typo", "fix lint" and friends are not bug fixes.
const COSMETIC = /\bfix(e[sd]|ing)?\s+((a|some|the)\s+)?(typos?|lint(ing)?|format(ting)?|whitespace|spelling|grammar|docs?|readme|changelog|comments?|indentation)\b/i;
const NOT_CODE = /^(docs|style|chore|ci|build)\b[(:!]/i;

export function isFix(subject: string): boolean {
    return FIX.test(subject) && !COSMETIC.test(subject) && !NOT_CODE.test(subject);
}

/**
 * Maps every author name to one name per person. Names that share an email, or emails that share a name, belong
 * to the same person, who gets the name they use most.
 */
export function unifyAuthors(commits: Pick<Commit, 'author' | 'email'>[]): Map<string, string> {
    const parent = new Map<string, string>();
    const find = (key: string): string => {
        let root = key;
        for (let next = parent.get(root); next !== undefined; next = parent.get(root)) root = next;
        return root;
    };
    const nameKey = (name: string) => `name:${name.toLowerCase()}`;

    const uses = new Map<string, number>();
    for (const { author, email } of commits) {
        uses.set(author, (uses.get(author) ?? 0) + 1);
        if (!email) continue;
        const a = find(nameKey(author));
        const b = find(`email:${email.toLowerCase()}`);
        if (a !== b) parent.set(b, a);
    }

    const best = new Map<string, string>();
    for (const [name] of [...uses].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) {
        const person = find(nameKey(name));
        if (!best.has(person)) best.set(person, name);
    }
    return new Map([...uses.keys()].map((name) => [name, best.get(find(nameKey(name)))!]));
}
