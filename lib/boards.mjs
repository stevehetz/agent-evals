// Pure rules for the Work page (#30): the owner's Project boards, one per repo, read into
// `board_items` rows (lib/schema.mjs) and grouped into Todo / In Progress / Done. The collector
// (lib/collect.mjs, `collect_boards`) fetches; this file decides.

import { parse_db_date, same_minute } from './dates.mjs';

/** Labels that mean the owner has to do something (the pipeline's conventions). */
export const NEEDS_YOU_LABELS = ['needs-owner', 'agent-stuck', 'you'];

/** Labels shown as badges on a card: the agent pipeline's states. */
export const AGENT_LABELS = [
    'agent',
    'agent-pr',
    'agent-stuck',
    'agent-found',
    'review-ok',
    'review-changes',
    'needs-owner',
    'hold',
    'you'
];

/** The columns, in the page's order. */
export const COLUMNS = [
    { key: 'todo', title: 'Todo' },
    { key: 'in_progress', title: 'In Progress' },
    { key: 'done', title: 'Done' }
];

/** How long a finished item stays in Done. */
export const DONE_DAYS = 14;

const DAY = 24 * 3600 * 1000;

/** The fields compared to decide whether a stored row changed. */
export const ROW_FIELDS = [
    'board',
    'board_title',
    'position',
    'kind',
    'repo',
    'number',
    'title',
    'url',
    'state',
    'status',
    'labels',
    'assignees',
    'pr',
    'pr_state',
    'updated_at',
    'closed_at'
];
const DATE_FIELDS = new Set(['updated_at', 'closed_at']);

const names = conn => (conn?.nodes || []).map(n => n?.name ?? n?.login).filter(Boolean);

/**
 * The PR an issue is linked to: an open one first, then a merged one, then any.
 * @param {{ number: number, state: string }[]} prs
 */
export function linked_pr(prs) {
    const list = (prs || []).filter(Boolean);
    return (
        list.find(p => p.state === 'OPEN') ||
        list.find(p => p.state === 'MERGED') ||
        list[0] ||
        null
    );
}

/**
 * One board item (a ProjectV2Item node, fetched in board order) as a `board_items` row.
 * @param {{ number: number, title: string }} board
 * @param {any} node
 * @param {number} position its place on the board, from 0
 */
export function board_item_row(board, node, position) {
    const c = node.content || {};
    const kind =
        c.__typename === 'PullRequest' ? 'pr' : c.__typename === 'Issue' ? 'issue' : 'draft';
    const pr = kind === 'issue' ? linked_pr(c.closedByPullRequestsReferences?.nodes) : null;
    return {
        item_id: node.id,
        board: board.number,
        board_title: board.title,
        position,
        kind,
        repo: c.repository?.nameWithOwner ?? null,
        number: c.number ?? null,
        title: String(c.title || '(untitled)'),
        url: c.url ?? null,
        state: kind === 'draft' ? 'open' : String(c.state || 'OPEN').toLowerCase(),
        status: node.fieldValueByName?.name ?? null,
        labels: names(c.labels).join(', ') || null,
        assignees: names(c.assignees).join(', ') || null,
        pr: pr?.number ?? null,
        pr_state: pr ? String(pr.state).toLowerCase() : null,
        updated_at: node.updatedAt || c.updatedAt || null,
        closed_at: c.closedAt ?? null
    };
}

/**
 * An open PR labelled `needs-owner` (from a search, not on a board) as a `board_items` row with
 * no board, so the "Needs you" list can show it.
 */
export function needs_owner_pr_row(node) {
    const repo = node.repository?.nameWithOwner;
    return {
        item_id: `pr:${repo}#${node.number}`,
        board: null,
        board_title: null,
        position: null,
        kind: 'pr',
        repo,
        number: node.number,
        title: String(node.title || ''),
        url: node.url,
        state: 'open',
        status: null,
        labels: names(node.labels).join(', ') || null,
        assignees: null,
        pr: null,
        pr_state: null,
        updated_at: node.updatedAt ?? null,
        closed_at: null
    };
}

/** A row's labels as a list. */
export function labels_of(row) {
    return String(row.labels || '')
        .split(',')
        .map(s => s.trim())
        .filter(Boolean);
}

/**
 * Which column an item is in: closed or merged, or a Status naming done, is Done; a Status
 * naming progress is In Progress; anything else (no Status, Todo, Backlog...) is Todo.
 * @returns {'todo' | 'in_progress' | 'done'}
 */
export function column_of(row) {
    if (row.state && row.state !== 'open') return 'done';
    const status = String(row.status || '').toLowerCase();
    if (/done|complete|closed|shipped/.test(status)) return 'done';
    if (/progress|doing|review/.test(status)) return 'in_progress';
    return 'todo';
}

/** Whether an item needs the owner: open, with one of NEEDS_YOU_LABELS. */
export function needs_you(row) {
    if (row.state && row.state !== 'open') return false;
    const labels = labels_of(row);
    return NEEDS_YOU_LABELS.some(l => labels.includes(l));
}

/** When an item finished: its closing time, else (Status Done but open) its last update. */
export function finished_at(row) {
    return parse_db_date(row.closed_at ?? row.updated_at);
}

const SHORT_DATE = new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC'
});
const SHORT_DATE_YEAR = new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC'
});

/**
 * How long ago a date was, short: 'just now', '5 min ago', '2 h ago' (under a day), 'yesterday'
 * (the UTC day before), else 'Nov 24' ('Nov 24, 2025' in another year); '–' if it isn't a date.
 * @param {string | number | Date | null | undefined} value an InvokeDB date cell, ISO or ms
 * @param {number} now
 */
export function relative_time(value, now) {
    const ms = typeof value === 'number' ? value : parse_db_date(value);
    if (!Number.isFinite(ms)) return '–';
    const ago = now - ms;
    if (ago < 60_000) return 'just now';
    if (ago < 3600_000) return `${Math.floor(ago / 60_000)} min ago`;
    if (ago < DAY) return `${Math.floor(ago / 3600_000)} h ago`;
    const day = t => Math.floor(t / DAY);
    if (day(now) - day(ms) === 1) return 'yesterday';
    const same_year = new Date(ms).getUTCFullYear() === new Date(now).getUTCFullYear();
    return (same_year ? SHORT_DATE : SHORT_DATE_YEAR).format(ms);
}

/**
 * A board's page on GitHub, from its number and one of its repos (the owner is the part
 * before '/'); null without a repo.
 * @param {{ board: number, repos: string[] }} board
 */
export function board_url(board) {
    const owner = (board.repos || []).map(r => String(r).split('/')[0]).find(Boolean);
    return owner ? `https://github.com/users/${owner}/projects/${board.board}` : null;
}

/**
 * The Work page: each board's items in Todo / In Progress / Done (Done only for the last
 * `done_days`, newest first; the others in board order), what needs the owner, and the `now`
 * it used.
 * @param {any[]} rows `board_items` rows
 * @param {{ now?: number, done_days?: number, board?: number | null }} [o] `board` keeps one
 */
export function work_view(rows, { now = Date.now(), done_days = DONE_DAYS, board = null } = {}) {
    const since = now - done_days * DAY;
    const boards = new Map();
    for (const row of rows) {
        if (row.board === null || row.board === undefined) continue;
        const n = Number(row.board);
        if (!boards.has(n)) {
            boards.set(n, {
                board: n,
                title: row.board_title || `Board ${n}`,
                repos: new Set(),
                columns: { todo: [], in_progress: [], done: [] },
                older_done: 0
            });
        }
        const b = boards.get(n);
        if (row.repo) b.repos.add(row.repo);
        const col = column_of(row);
        if (col === 'done' && !(finished_at(row) >= since)) {
            b.older_done++;
            continue;
        }
        b.columns[col].push(row);
    }
    const by_position = (a, b) => (Number(a.position) || 0) - (Number(b.position) || 0);
    const all = [...boards.values()]
        .map(b => {
            b.columns.todo.sort(by_position);
            b.columns.in_progress.sort(by_position);
            b.columns.done.sort((x, y) => finished_at(y) - finished_at(x));
            return { ...b, repos: [...b.repos].sort() };
        })
        .sort((a, b) => a.board - b.board);
    const shown = board === null ? all : all.filter(b => b.board === board);
    const keep = new Set(shown.map(b => b.board));

    // Needs you: open board items with a label, then PRs labelled needs-owner; once each
    const seen = new Set();
    const needs = [];
    for (const row of rows) {
        const on_board = row.board !== null && row.board !== undefined;
        if (on_board && !keep.has(Number(row.board))) continue;
        if (!needs_you(row)) continue;
        const key = row.repo && row.number ? `${row.repo}#${row.number}` : row.item_id;
        if (seen.has(key)) continue;
        if (!on_board && board !== null && !shown.some(b => b.repos.includes(row.repo))) continue;
        seen.add(key);
        needs.push(row);
    }
    needs.sort((a, b) => parse_db_date(b.updated_at) - parse_db_date(a.updated_at));

    return {
        now,
        boards: shown,
        all_boards: all.map(b => ({ board: b.board, title: b.title })),
        needs_you: needs,
        counts: COLUMNS.reduce(
            (o, c) => ({ ...o, [c.key]: shown.reduce((n, b) => n + b.columns[c.key].length, 0) }),
            {}
        )
    };
}

/**
 * Whether a read of the boards can replace the stored rows: a read with no board items while
 * some are stored is a token that can't see the boards (one without read:project may get an
 * empty list, not an error), never "every board was emptied", so it must not delete them.
 */
export function can_replace(stored, fresh) {
    const on_board = row => row.board !== null && row.board !== undefined;
    return fresh.some(on_board) || !stored.some(on_board);
}

function same(field, a, b) {
    const empty = v => v === null || v === undefined || v === '';
    if (empty(a) && empty(b)) return true;
    if (empty(a) || empty(b)) return false;
    if (DATE_FIELDS.has(field)) return same_minute(a, b);
    if (typeof b === 'number') return Number(a) === b;
    return String(a) === String(b);
}

/**
 * What to write so the stored rows match the fresh ones, keyed by `item_id`: rows to insert,
 * updates (the `_id` and only the changed fields; a field that became empty is set to null)
 * and the `_id`s of rows no longer there. A stored item_id seen twice keeps the first and
 * deletes the rest.
 */
export function diff_rows(stored, fresh) {
    const by_id = new Map();
    const remove = [];
    for (const row of stored) {
        if (by_id.has(row.item_id)) remove.push(row._id);
        else by_id.set(row.item_id, row);
    }
    const insert = [];
    const update = [];
    const fresh_ids = new Set();
    for (const row of fresh) {
        if (fresh_ids.has(row.item_id)) continue;
        fresh_ids.add(row.item_id);
        const old = by_id.get(row.item_id);
        if (!old) {
            insert.push(row);
            continue;
        }
        const changed = {};
        for (const f of ROW_FIELDS) {
            if (!same(f, old[f], row[f])) changed[f] = row[f] ?? null;
        }
        if (Object.keys(changed).length) update.push({ _id: old._id, ...changed });
    }
    for (const [id, row] of by_id) if (!fresh_ids.has(id)) remove.push(row._id);
    return { insert, update, remove };
}
