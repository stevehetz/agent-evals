// `npm run status` (#83): Work's view as plain text, for a Claude Code session in the terminal.
// Pure: scripts/status.mjs reads the boards copy (`board_items` + `board_sync`, #77) and hands
// it here, with the live pipeline's copy (#81) for where held PRs stand; the grouping is Work's own (lib/boards.mjs `work_view`, `work_groups`).

import { labels_of, owner_pr_state, work_groups, work_view } from './boards.mjs';
import { NO_LIVE } from './live-copy.mjs';

/** A copy older than this gets a warning: the pinger (every minute) may be down. */
export const STALE_MS = 10 * 60_000;

/** Todo items shown per board without `--all`. */
export const TODO_SHOWN = 5;

/** The label that queues an issue for the agent. */
export const QUEUED_LABEL = 'agent';

export const USAGE ='usage: npm run status [-- --board <n>] [-- --all] [-- --json]';

/**
 * The command line: `--board <n>` (one board), `--all` (every Todo), `--json`, `--help`.
 * @param {string[]} argv the arguments after the script
 * @returns {{ board: number | null, all: boolean, json: boolean, help: boolean, error?: string }}
 */
export function parse_args(argv) {
    const o = { board: null, all: false, json: false, help: false };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--all') o.all = true;
        else if (a === '--json') o.json = true;
        else if (a === '--help' || a === '-h') o.help = true;
        else if (a === '--board' || a.startsWith('--board=')) {
            const v = a === '--board' ? argv[++i] : a.slice('--board='.length);
            const n = Number(v);
            if (!Number.isInteger(n) || n < 1) return { ...o, error: `--board needs a board number\n${USAGE}` };
            o.board = n;
        } else return { ...o, error: `unknown option ${a}\n${USAGE}` };
    }
    return o;
}

/**
 * How long ago, short: '40s ago', '5 min ago', '2 h 5 min ago', '3 d ago'.
 * @param {number} ms
 */
export function ago(ms) {
    const s = Math.max(0, Math.floor(ms / 1000));
    if (s < 60) return `${s}s ago`;
    const min = Math.floor(s / 60);
    if (min < 60) return `${min} min ago`;
    const h = Math.floor(min / 60);
    if (h < 24) return min % 60 ? `${h} h ${min % 60} min ago` : `${h} h ago`;
    return `${Math.floor(h / 24)} d ago`;
}

/** An item as `repo#number`, or `draft` for a draft. */
const ref = row => (row.repo && row.number ? `${row.repo}#${row.number}` : 'draft');

/**
 * Where a PR waiting on the owner stands, as Work says it (#65, #175): from the live copy's
 * labels, CI and mergeable state when it has the PR, else from the row's labels.
 * @param {any} row
 * @param {{ prs: Record<string, Record<number, any>> }} live
 */
const owner_state = (row, live) => {
    const fresh = row.repo && row.number ? live.prs[row.repo]?.[Number(row.number)] : undefined;
    return owner_pr_state(row, {
        labels: fresh?.labels ?? null,
        ci: fresh?.ci ?? null,
        mergeable: fresh?.mergeable ?? null
    });
};

const brief = (row, live = NO_LIVE) => ({
    ref: ref(row),
    repo: row.repo ?? null,
    number: row.number == null ? null : Number(row.number),
    kind: row.kind,
    title: row.title,
    labels: labels_of(row),
    url: row.url ?? null,
    board: row.board == null ? null : Number(row.board),
    status: row.status ?? null,
    queued: labels_of(row).includes(QUEUED_LABEL),
    owner_pr_state: owner_state(row, live)?.label ?? null
});

/**
 * What `npm run status` shows: when the copy was read and whether it's stale, Needs you, In
 * Progress, and each board's next Todo items (all of them with `all`), which are queued (the
 * `agent` label) and how many are hidden, and how many are in its Backlog (#160: a count, not
 * the list). Rows in plain fields, ready for `--json`.
 * @param {any[]} rows board item rows from the copy
 * @param {{ fetched_at?: number | null, error?: string | null } | null} sync the `board_sync` row
 * @param {{ now?: number, board?: number | null, all?: boolean, todo_shown?: number,
 *   live?: { prs: Record<string, Record<number, any>> } }} [o] `live` the live pipeline's copy
 *   (`live_from_rows`, #81), for where each PR waiting on the owner stands (#175: Conflicts)
 */
export function status_view(
    rows,
    sync,
    { now = Date.now(), board = null, all = false, todo_shown = TODO_SHOWN, live = NO_LIVE } = {}
) {
    const fetched_at = Number(sync?.fetched_at) || null;
    const view = work_view(rows, { now, board, owner_state: r => owner_state(r, live) });
    const groups = Object.fromEntries(work_groups(view).map(g => [g.key, g.rows]));
    const brief_of = r => brief(r, live);
    const todo = view.boards.map(b => {
        const items = groups.todo.filter(r => Number(r.board) === b.board);
        const shown = all ? items : items.slice(0, todo_shown);
        return {
            board: b.board,
            title: b.title,
            count: items.length,
            queued: items.filter(r => labels_of(r).includes(QUEUED_LABEL)).length,
            items: shown.map(brief_of),
            hidden: items.length - shown.length,
            backlog: groups.backlog.filter(r => Number(r.board) === b.board).length
        };
    });
    return {
        now,
        fetched_at,
        age_ms: fetched_at ? now - fetched_at : null,
        stale: !fetched_at || now - fetched_at > STALE_MS,
        error: sync?.error || null,
        board,
        boards: view.all_boards,
        needs_you: groups.needs_you.map(brief_of),
        in_progress: groups.in_progress.map(brief_of),
        todo
    };
}

/**
 * One item of `status_view`, plain: `repo#number title [labels]`, then (for a PR waiting on the
 * owner) where it stands, e.g. `— Ready to merge`.
 */
export function item_line(item) {
    const tags = item.labels.length ? ` [${item.labels.join(', ')}]` : '';
    const state = item.owner_pr_state ? ` — ${item.owner_pr_state}` : '';
    return `${item.ref} ${item.title}${tags}${state}`;
}

const line = item => `  ${item_line(item)}`;

/**
 * `status_view` as plain text.
 * @param {ReturnType<typeof status_view>} s
 */
export function format_status(s) {
    const out = [];
    if (!s.fetched_at) out.push('No copy of the boards yet (the pinger or a Work page visit fills it).');
    else {
        out.push(`Boards as of ${ago(s.age_ms ?? 0)} (${new Date(s.fetched_at).toISOString()})`);
        if (s.stale) out.push(`Warning: the copy is over ${STALE_MS / 60_000} min old; the pinger may be down.`);
    }
    if (s.error) out.push(`Last refresh failed: ${s.error}`);
    if (s.board !== null && !s.boards.some(b => b.board === s.board)) {
        const known = s.boards.map(b => `${b.board} (${b.title})`).join(', ') || 'none';
        out.push(`No board ${s.board} in the copy. Boards: ${known}.`);
    }
    const section = (title, items) => {
        out.push('', `${title} (${items.length})`);
        if (!items.length) out.push('  –');
        out.push(...items.map(line));
    };
    section('Needs you', s.needs_you);
    section('In Progress', s.in_progress);
    for (const b of s.todo) {
        const queued = b.queued ? `, ${b.queued} queued` : '';
        out.push('', `Todo · ${b.title} (board ${b.board}: ${b.count}${queued})`);
        if (!b.items.length) out.push('  –');
        out.push(...b.items.map(i => `${line(i)}${i.queued ? '  (queued)' : ''}`));
        if (b.hidden) out.push(`  … ${b.hidden} more (--all)`);
        if (b.backlog) out.push(`  Backlog: ${b.backlog}`);
    }
    return out.join('\n');
}
