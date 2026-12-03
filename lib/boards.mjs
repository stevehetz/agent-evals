// Pure rules for the Work page (#30): the owner's Project boards as board item rows, grouped
// into Todo / In Progress / Done. lib/boards-fetch.mjs reads GitHub (#52), lib/boards-sync.mjs
// keeps InvokeDB's copy current (#77); this file decides.

import { parse_db_date, same_minute } from './dates.mjs';

/** Labels that mean the owner has to do something (the pipeline's conventions). */
export const NEEDS_YOU_LABELS = ['needs-owner', 'agent-stuck', 'you'];

/** Labels that put an open PR in Needs you, waiting for the owner to merge it (#65). */
export const OWNER_PR_LABELS = ['needs-owner', 'hold'];

/** The review's verdicts, shown in their status colour. */
const REVIEW_TONES = { 'review-changes': 'critical', 'review-ok': 'good' };

/**
 * What a label means on the Work table (#36), for its colour: the owner's labels ('owner', a
 * warning dot), the review's verdicts ('critical' for review-changes, 'good' for review-ok);
 * every other label, the type labels (bug, enhancement, ...) included, is 'muted'.
 * @param {string} label
 * @returns {'owner' | 'critical' | 'good' | 'muted'}
 */
export function label_tone(label) {
    if (NEEDS_YOU_LABELS.includes(label)) return 'owner';
    return REVIEW_TONES[label] || 'muted';
}

const TONE_ORDER = ['owner', 'critical', 'good', 'muted'];

/**
 * A row's labels with their tone: the ones that mean something first (the owner's, then the
 * review's), the rest in their own order.
 * @returns {{ name: string, tone: string }[]}
 */
export function label_badges(row) {
    return labels_of(row)
        .map((name, i) => ({ name, tone: label_tone(name), i }))
        .sort((a, b) => TONE_ORDER.indexOf(a.tone) - TONE_ORDER.indexOf(b.tone) || a.i - b.i)
        .map(({ name, tone }) => ({ name, tone }));
}

/**
 * The PR in an item's PR column: an issue's linked PR, or a PR item itself, with its state
 * (open, merged, closed). Null for an issue without one, or a draft.
 * @returns {{ number: number, state: string, url: string } | null}
 */
export function pr_of(row) {
    if (!row.repo || row.kind === 'draft') return null;
    const own = row.kind === 'pr';
    const number = own ? row.number : row.pr;
    if (!number) return null;
    const state = String((own ? row.state : row.pr_state) || 'open').toLowerCase();
    return { number: Number(number), state, url: `https://github.com/${row.repo}/pull/${number}` };
}

/** The columns, in the page's order. */
export const COLUMNS = [
    { key: 'todo', title: 'Todo' },
    { key: 'in_progress', title: 'In Progress' },
    { key: 'backlog', title: 'Backlog' },
    { key: 'done', title: 'Done' }
];

/** How long a finished item stays in Done. */
export const DONE_DAYS = 14;

/** A board with nothing done in DONE_DAYS shows its last this many done items instead (#166). */
export const QUIET_DONE_SHOWN = 10;

const DAY = 24 * 3600 * 1000;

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
 * One board item (a ProjectV2Item node, fetched in board order) as a board item row.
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
 * An open PR labelled `needs-owner` or `hold` (from a search, not on a board) as a board item
 * row with no board, so the "Needs you" list can show it.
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
 * naming progress is In Progress; an open item whose Status names backlog (on the board, not
 * planned yet, #160) is Backlog; anything else (no Status, Todo...) is Todo.
 * @returns {'todo' | 'in_progress' | 'backlog' | 'done'}
 */
export function column_of(row) {
    if (row.state && row.state !== 'open') return 'done';
    const status = String(row.status || '').toLowerCase();
    if (/done|complete|closed|shipped/.test(status)) return 'done';
    if (/progress|doing|review/.test(status)) return 'in_progress';
    if (/backlog/.test(status)) return 'backlog';
    return 'todo';
}

/**
 * Whether an item needs the owner: open, with one of NEEDS_YOU_LABELS, or a PR with one of
 * OWNER_PR_LABELS (`hold` too: it waits for the owner to merge it, #65). Backlog outranks
 * `you` (#160): an issue in Backlog whose only such label is `you` isn't planned yet, so it
 * stays in Backlog; `needs-owner` and `agent-stuck` still put it in Needs you.
 */
export function needs_you(row) {
    if (row.state && row.state !== 'open') return false;
    const labels = labels_of(row);
    if (row.kind === 'pr' && OWNER_PR_LABELS.some(l => labels.includes(l))) return true;
    const have = NEEDS_YOU_LABELS.filter(l => labels.includes(l));
    if (row.kind !== 'pr' && column_of(row) === 'backlog' && have.every(l => l === 'you')) return false;
    return have.length > 0;
}

/** The badges of a PR waiting on the owner (#65), with their tone. */
export const OWNER_PR_STATES = {
    ready: { label: 'Ready to merge', tone: 'good' },
    in_review: { label: 'In review', tone: 'running' },
    changes: { label: 'Changes requested', tone: 'critical' },
    failing: { label: 'Checks failing', tone: 'critical' },
    conflicts: { label: 'Conflicts', tone: 'critical' }
};

/**
 * Where an open PR waiting on the owner (`needs-owner` or `hold`) stands, or null for any
 * other row: CI failed → Checks failing; merge conflicts with its base → Conflicts (#175: it
 * can't be merged, whatever the review said); `review-changes` → Changes requested;
 * `review-ok` with CI passed → Ready to merge (CI unknown, without live data, counts as
 * passed, as in the pipeline stage, and so does a mergeable state GitHub hasn't worked out);
 * otherwise (no verdict yet, or CI still running) → In review.
 * @param {{ kind: string, state?: string | null, labels?: string | null }} row
 * @param {{ labels?: string[] | null, ci?: 'success' | 'failure' | 'pending' | null,
 *   mergeable?: 'clean' | 'conflicting' | null }} [o]
 *   `labels` the PR's live labels (else the row's), `ci` its checks, `mergeable` whether it
 *   merges cleanly (null when unknown)
 * @returns {{ key: string, label: string, tone: string } | null}
 */
export function owner_pr_state(row, { labels = null, ci = null, mergeable = null } = {}) {
    if (row.kind !== 'pr' || (row.state && row.state !== 'open')) return null;
    const have = new Set(labels || labels_of(row));
    if (!OWNER_PR_LABELS.some(l => have.has(l))) return null;
    const state = key => ({ key, ...OWNER_PR_STATES[key] });
    if (ci === 'failure') return state('failing');
    if (mergeable === 'conflicting') return state('conflicts');
    if (have.has('review-changes')) return state('changes');
    if (have.has('review-ok') && ci !== 'pending') return state('ready');
    return state('in_review');
}

/**
 * Needs you in order (#65): PRs ready to merge first, then the rest in their order (a stable
 * sort, so newest first stays within each part).
 * @template T
 * @param {T[]} rows
 * @param {(row: T) => { key: string } | null} state_of `owner_pr_state` with the live data
 * @returns {T[]}
 */
export function order_needs_you(rows, state_of) {
    const rank = row => (state_of(row)?.key === 'ready' ? 0 : 1);
    return rows
        .map((row, i) => ({ row, i, r: rank(row) }))
        .sort((a, b) => a.r - b.r || a.i - b.i)
        .map(x => x.row);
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

/** A repo's short name: `dash` for `stevehetzl/dash`. */
export function short_repo(repo) {
    const r = String(repo || '');
    return r.slice(r.lastIndexOf('/') + 1);
}

/**
 * Each repo's home board (#143): the board holding the most of its items (on a tie, the lower
 * number), as repo → `{ board, title }`. A PR waiting on the owner isn't on a board, so it takes
 * its repo's home board's title and is listed under that board.
 * @param {any[]} rows board item rows
 * @returns {Map<string, { board: number, title: string }>}
 */
export function home_boards(rows) {
    /** @type {Map<string, Map<number, { count: number, title: string }>>} */
    const counts = new Map();
    for (const row of rows) {
        if (row.board === null || row.board === undefined || !row.repo) continue;
        const n = Number(row.board);
        if (!counts.has(row.repo)) counts.set(row.repo, new Map());
        const per = /** @type {Map<number, { count: number, title: string }>} */ (
            counts.get(row.repo)
        );
        const c = per.get(n) || { count: 0, title: row.board_title || `Board ${n}` };
        c.count++;
        per.set(n, c);
    }
    const homes = new Map();
    for (const [repo, per] of counts) {
        const [board, c] = [...per].sort((a, b) => b[1].count - a[1].count || a[0] - b[0])[0];
        homes.set(repo, { board, title: c.title });
    }
    return homes;
}

/**
 * The Work page: each board's items in Todo / In Progress / Backlog / Done (Done only for the last
 * `done_days`, newest first, or for a board with none its last QUIET_DONE_SHOWN done items,
 * each marked `older: true`, #166; the others in board order), what needs the owner, and the
 * `now` it used. `older_done` counts each board's done items not shown.
 * @param {any[]} rows board item rows (lib/boards-fetch.mjs)
 * @param {{ now?: number, done_days?: number, board?: number | null,
 *   owner_state?: (row: any) => { key: string } | null }} [o] `board` keeps one;
 *   `owner_state` where a PR waiting on the owner stands, for Needs you's order (#175: with the
 *   live data, so a held PR with conflicts or failing checks isn't put first), else from labels
 */
export function work_view(
    rows,
    { now = Date.now(), done_days = DONE_DAYS, board = null, owner_state = r => owner_pr_state(r) } = {}
) {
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
                columns: { todo: [], in_progress: [], backlog: [], done: [] },
                older: [],
                older_done: 0
            });
        }
        const b = boards.get(n);
        if (row.repo) b.repos.add(row.repo);
        const col = column_of(row);
        if (col === 'done' && !(finished_at(row) >= since)) {
            b.older.push(row);
            continue;
        }
        b.columns[col].push(row);
    }
    const by_position = (a, b) => (Number(a.position) || 0) - (Number(b.position) || 0);
    const newest_first = (x, y) => finished_at(y) - finished_at(x);
    const all = [...boards.values()]
        .map(({ older, ...b }) => {
            b.columns.todo.sort(by_position);
            b.columns.in_progress.sort(by_position);
            b.columns.backlog.sort(by_position);
            b.columns.done.sort(newest_first);
            // A quiet board (#166), nothing done in `done_days`: its last done items, marked older
            if (!b.columns.done.length && older.length) {
                b.columns.done = older
                    .sort(newest_first)
                    .slice(0, QUIET_DONE_SHOWN)
                    .map(row => ({ ...row, older: true }));
            }
            b.older_done = older.length - b.columns.done.filter(r => r.older).length;
            return { ...b, repos: [...b.repos].sort() };
        })
        .sort((a, b) => a.board - b.board);
    const shown = board === null ? all : all.filter(b => b.board === board);
    const keep = new Set(shown.map(b => b.board));

    // Needs you: open board items with a label, then PRs labelled needs-owner or hold; once
    // each, newest first but PRs ready to merge (by their labels here) before the rest. A PR
    // off the boards takes its repo's home board (#143): its title, and only that board's filter
    // lists it; a repo on no board shows its short name, and only under All.
    const homes = home_boards(rows);
    const seen = new Set();
    const needs = [];
    for (const row of rows) {
        const on_board = row.board !== null && row.board !== undefined;
        if (on_board && !keep.has(Number(row.board))) continue;
        if (!needs_you(row)) continue;
        const key = row.repo && row.number ? `${row.repo}#${row.number}` : row.item_id;
        if (seen.has(key)) continue;
        const home = on_board ? null : homes.get(row.repo);
        if (!on_board && board !== null && !(home && keep.has(home.board))) continue;
        seen.add(key);
        needs.push(
            on_board
                ? row
                : { ...row, board_title: home ? home.title : short_repo(row.repo) || null }
        );
    }
    needs.sort((a, b) => parse_db_date(b.updated_at) - parse_db_date(a.updated_at));

    return {
        now,
        boards: shown,
        all_boards: all.map(b => ({ board: b.board, title: b.title })),
        needs_you: order_needs_you(needs, owner_state),
        counts: COLUMNS.reduce(
            (o, c) => ({ ...o, [c.key]: shown.reduce((n, b) => n + b.columns[c.key].length, 0) }),
            {}
        )
    };
}

/** Done rows on each page of the Work table's Done group (#75). */
export const DONE_SHOWN = 10;

/**
 * One page of a list (#75): the page asked for (1-based, from the URL), clamped to the pages
 * there are; anything that isn't a whole number ("all", "", "x") is page 1. `start` and `end`
 * slice the list (`end` exclusive); an empty list is page 1 of 1.
 * @param {number} count
 * @param {unknown} asked
 * @param {number} [per]
 */
export function page_of(count, asked, per = DONE_SHOWN) {
    const pages = Math.max(1, Math.ceil(count / per));
    const n = Number(asked);
    const page = Number.isInteger(n) ? Math.min(Math.max(n, 1), pages) : 1;
    const start = (page - 1) * per;
    return { page, pages, start, end: Math.min(start + per, count) };
}

/** The Work table's groups, in order (#36). */
export const GROUPS = [
    { key: 'needs_you', title: 'Needs you' },
    { key: 'in_progress', title: 'In Progress' },
    { key: 'todo', title: 'Todo' },
    { key: 'backlog', title: 'Backlog' },
    { key: 'done', title: 'Done' }
];

const item_key = row => (row.repo && row.number ? `${row.repo}#${row.number}` : row.item_id);

/**
 * The Work table (#36) from a `work_view`: Needs you, then In Progress, Todo and Backlog (#160)
 * (by board, then board order) without the items already in Needs you, then Done (newest first, one page of
 * `done_shown` at a time, #75: `done_page` as in the URL, see `page_of`). Each group has its
 * full `count`, the `rows` shown and how many are `hidden`; Done also has its `page` (`page`,
 * `pages`, `start`, `end`).
 * @param {{ boards: any[], needs_you: any[] }} view
 * @param {{ done_page?: unknown, done_shown?: number }} [o]
 */
export function work_groups(view, { done_page = 1, done_shown = DONE_SHOWN } = {}) {
    const needs = view.needs_you;
    const taken = new Set(needs.map(item_key));
    const column = key =>
        view.boards.flatMap(b => b.columns[key]).filter(row => !taken.has(item_key(row)));
    const done = column('done').sort((x, y) => finished_at(y) - finished_at(x));
    const all = {
        needs_you: needs,
        in_progress: column('in_progress'),
        todo: column('todo'),
        backlog: column('backlog'),
        done
    };
    return GROUPS.map(g => {
        if (g.key !== 'done') return { ...g, count: all[g.key].length, rows: all[g.key], hidden: 0 };
        const page = page_of(done.length, done_page, done_shown);
        const rows = done.slice(page.start, page.end);
        return { ...g, count: done.length, rows, hidden: done.length - rows.length, page };
    });
}

/**
 * Each board's counts for the summary above the table: Todo, In Progress, Backlog and Done (the last
 * `done_days`, or a quiet board's last done items, #166), as on the board.
 * @param {{ boards: any[] }} view
 */
export function board_summaries(view) {
    return view.boards.map(b => ({
        board: b.board,
        title: b.title,
        todo: b.columns.todo.length,
        in_progress: b.columns.in_progress.length,
        backlog: b.columns.backlog.length,
        done: b.columns.done.length
    }));
}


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

/** (#77) Work's copy of the boards is refreshed in the background once it's this old… */
export const REFRESH_AFTER_MS = 15_000;
/** …and once it's this old (or was never read), the page waits for a fresh read instead. */
export const WAIT_AFTER_MS = 2 * 60_000;
/** A refresh that hasn't finished after this long is taken as dead, and its lock as free. */
export const LOCK_MS = 60_000;

/**
 * What the Work page does with the stored copy (#77), from the `board_sync` row: `fresh` shows
 * it; `stale` shows it and refreshes in the background; `wait` refreshes first (never read, or
 * older than WAIT_AFTER_MS), so a first visit after a long gap doesn't show old boards.
 * @param {{ fetched_at?: number|null } | null | undefined} sync
 * @param {number} now
 */
export function copy_state(sync, now) {
    const at = Number(sync?.fetched_at) || 0;
    if (!at) return 'wait';
    const age = now - at;
    if (age >= WAIT_AFTER_MS) return 'wait';
    return age >= REFRESH_AFTER_MS ? 'stale' : 'fresh';
}

/**
 * Whether a refresh may start now (#77): none is running, or the one running started more than
 * LOCK_MS ago (it died), and the copy isn't already fresh (another refresh just finished).
 * `force` (the Mac mini's pinger) skips the freshness check, not the lock.
 * @param {{ fetched_at?: number|null, refreshing_at?: number|null } | null | undefined} sync
 * @param {number} now
 * @param {{ force?: boolean }} [o]
 */
export function may_refresh(sync, now, { force = false } = {}) {
    const running = Number(sync?.refreshing_at) || 0;
    if (running && now - running < LOCK_MS) return false;
    return force || copy_state(sync, now) !== 'fresh';
}
