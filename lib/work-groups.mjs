// Which of Work's groups are open (#132), remembered in this browser so a collapsed group (Done
// has hundreds of items) stays collapsed across reloads, boards and the 15 s refresh. With
// nothing saved, a group takes its default (#144): Done and Backlog (#160) closed, the
// others open. The
// component (components/work-group.tsx) reads and writes localStorage under GROUPS_KEY; these
// are the pure rules, tested in test/work-groups.test.mjs.

/** The localStorage key: one JSON object `{ [group]: boolean }`, shared by every board. */
export const GROUPS_KEY = 'work-groups';

/** The groups Work shows (`work_groups` in lib/boards.mjs). */
export const GROUP_KEYS = ['needs_you', 'in_progress', 'todo', 'backlog', 'done'];

/**
 * Each group's state when this browser saved none: Done (#144, hundreds of items) and Backlog
 * (#160, work not planned yet) closed.
 */
export const DEFAULT_OPEN = { needs_you: true, in_progress: true, todo: true, backlog: false, done: false };

/**
 * A group's default: `DEFAULT_OPEN`'s, open for a group it doesn't know.
 * @param {string} group
 * @returns {boolean}
 */
export function default_open(group) {
    return /** @type {Record<string, boolean>} */ (DEFAULT_OPEN)[group] ?? true;
}

/**
 * The saved state from its JSON text: only known groups with a boolean are kept; anything
 * missing, malformed or old gives `{}` (every group at its default).
 * @param {string | null | undefined} raw
 * @returns {Record<string, boolean>}
 */
export function parse_groups(raw) {
    let v;
    try {
        v = JSON.parse(raw || '{}');
    } catch {
        return {};
    }
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
    /** @type {Record<string, boolean>} */
    const out = {};
    for (const k of GROUP_KEYS) if (typeof v[k] === 'boolean') out[k] = v[k];
    return out;
}

/**
 * Whether a group is open: its saved state, else its default (`fallback`, else `default_open`).
 * @param {Record<string, boolean>} saved
 * @param {string} group
 * @param {boolean} [fallback]
 * @returns {boolean}
 */
export function group_open(saved, group, fallback = default_open(group)) {
    return typeof saved[group] === 'boolean' ? saved[group] : fallback;
}

/**
 * The text to save after a group was toggled: the saved state with this group's set.
 * @param {string | null | undefined} raw
 * @param {string} group
 * @param {boolean} open
 */
export function save_group(raw, group, open) {
    const saved = parse_groups(raw);
    if (GROUP_KEYS.includes(group)) saved[group] = open;
    return JSON.stringify(saved);
}
