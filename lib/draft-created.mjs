// Drafts created from the Agent panel, remembered in this browser (#130), so a reload shows a
// created draft as created instead of its Create buttons again. The component
// (components/draft-batch.tsx) reads and writes localStorage under CREATED_KEY; these are the
// pure rules, tested in test/draft-created.test.mjs.

/** The localStorage key. */
export const CREATED_KEY = 'agent-created';

/** The most entries kept, newest first. */
export const CREATED_MAX = 200;

/**
 * @typedef {{ repo: string, number: number, url: string, existing: boolean }} Created
 * @typedef {Created & { key: string, body: string }} Entry
 */

/**
 * The entry's key: the conversation, the draft's repo and its original title (the one in the
 * stored reply, not an edited one). Null without a conversation id: nothing is remembered.
 */
export function created_key(conversation, repo, title) {
    if (!conversation) return null;
    return JSON.stringify([String(conversation), repo || '', String(title ?? '')]);
}

/** The stored list from its JSON text; anything malformed is left out. */
export function parse_created(raw) {
    let v;
    try {
        v = JSON.parse(raw || '[]');
    } catch {
        return [];
    }
    if (!Array.isArray(v)) return [];
    return v.filter(
        e =>
            e &&
            typeof e === 'object' &&
            typeof e.key === 'string' &&
            typeof e.repo === 'string' &&
            Number.isInteger(e.number) &&
            typeof e.url === 'string' &&
            typeof e.body === 'string'
    ).map(e => ({ key: e.key, repo: e.repo, number: e.number, url: e.url, existing: !!e.existing, body: e.body }));
}

/** The saved entry for a draft of this conversation, or null. */
export function find_created(list, conversation, repo, title) {
    const key = created_key(conversation, repo, title);
    if (!key) return null;
    return (list || []).find(e => e.key === key) || null;
}

/**
 * The list with this draft's entry first (replacing an older one for the same key), capped at
 * `max`. Unchanged without a conversation id.
 */
export function save_created(list, conversation, repo, title, created, body, max = CREATED_MAX) {
    const key = created_key(conversation, repo, title);
    if (!key) return list || [];
    const entry = {
        key,
        repo: created.repo,
        number: created.number,
        url: created.url,
        existing: !!created.existing,
        body: String(body ?? '')
    };
    return [entry, ...(list || []).filter(e => e.key !== key)].slice(0, max);
}
