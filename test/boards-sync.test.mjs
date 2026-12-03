import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BOARD_ITEMS_QUERY, BOARDS_QUERY, NEEDS_OWNER_QUERY } from '../lib/boards-fetch.mjs';
import { LOCK_SETTLE_MS, one_per_item, read_sync, refresh_boards as refresh_real, SYNC_ID } from '../lib/boards-sync.mjs';
import { LOCK_MS } from '../lib/boards.mjs';
import { live_from_rows } from '../lib/live-copy.mjs';

function issue(id, number) {
    return {
        id,
        updatedAt: '2026-11-28T10:00:00Z',
        fieldValueByName: { name: 'Todo' },
        content: {
            __typename: 'Issue',
            number,
            title: `Issue ${number}`,
            state: 'OPEN',
            url: `https://github.com/stevehetzl/agent-console/issues/${number}`,
            closedAt: null,
            updatedAt: '2026-11-28T10:00:00Z',
            repository: { nameWithOwner: 'stevehetzl/agent-console' },
            labels: { nodes: [] },
            assignees: { nodes: [] },
            closedByPullRequestsReferences: { nodes: [] }
        }
    };
}

/**
 * A fake GitHub with one board holding `items`, or one that fails. Its REST answers (the live
 * pipeline's reads, #81) come from `rest` by path, else an empty list.
 */
function fake_github(items, { fail = null, rest = {} } = {}) {
    let calls = 0;
    return {
        get calls() {
            return calls;
        },
        async graphql(query) {
            calls++;
            if (fail) throw new Error(fail);
            if (query === BOARDS_QUERY) {
                return { repositoryOwner: { projectsV2: { nodes: [{ number: 2, title: 'agent-console', closed: false }] } } };
            }
            if (query === BOARD_ITEMS_QUERY) {
                return {
                    repositoryOwner: {
                        projectV2: { items: { nodes: items, pageInfo: { hasNextPage: false, endCursor: null } } }
                    }
                };
            }
            if (query === NEEDS_OWNER_QUERY) return { search: { nodes: [] } };
            throw new Error('unknown query');
        },
        async json(path) {
            calls++;
            if (fail) throw new Error(fail);
            const answer = rest[path];
            if (answer instanceof Error) throw answer;
            if (answer) return structuredClone(answer);
            return path.includes('/pulls') ? [] : { workflow_runs: [] };
        }
    };
}

/** A fake InvokeDB: tables in memory, `_id`s handed out, every write recorded. */
function fake_db(tables = {}) {
    let next = 1;
    const data = { board_items: [], board_sync: [], live_pipeline: [], ...structuredClone(tables) };
    const writes = [];
    return {
        data,
        writes,
        async query_all(table) {
            return structuredClone(data[table]);
        },
        async insert(table, rows) {
            writes.push(['insert', table, rows.length]);
            for (const r of rows) data[table].push({ _id: `id${next++}`, ...r });
        },
        async update(table, rows) {
            writes.push(['update', table, rows.length]);
            for (const r of rows) Object.assign(data[table].find(x => x._id === r._id), r);
        },
        async delete(table, ids) {
            writes.push(['delete', table, ids.length]);
            data[table] = data[table].filter(x => !ids.includes(x._id));
        }
    };
}

const NOW = 10_000_000;
const clock = (t = NOW) => () => t;
/** refresh_boards without the lock's real wait (tests that race two refreshes pass their own). */
const refresh_boards = (/** @type {any} */ o) => refresh_real({ sleep: async () => {}, ...o });

test('refresh_boards: of two refreshes at once, only the one that stamped the lock last runs', async () => {
    const db = fake_db({ board_sync: [{ _id: 's', id: SYNC_ID, fetched_at: NOW - 60_000, refreshing_at: 0 }] });
    const waits = [];
    const sleep = (/** @type {number} */ ms) => {
        waits.push(ms);
        return new Promise(resolve => setTimeout(resolve, 5));
    };
    const gh_a = fake_github([issue('a', 1), issue('b', 2)]);
    const gh_b = fake_github([issue('a', 1), issue('b', 2)]);
    const [a, b] = await Promise.all([
        refresh_real({ gh: gh_a, db, owners: ['x'], now: clock(NOW), sleep }),
        refresh_real({ gh: gh_b, db, owners: ['x'], now: clock(NOW + 1), sleep })
    ]);
    assert.deepEqual(waits, [LOCK_SETTLE_MS, LOCK_SETTLE_MS]);
    assert.deepEqual(a, { ran: false, why: 'running' });
    assert.equal(b.ran, true);
    assert.equal(gh_a.calls, 0);
    assert.deepEqual(db.data.board_items.map(r => r.item_id).sort(), ['a', 'b']);
    const sync = await read_sync(db);
    assert.equal(sync.refreshing_at, 0);
    assert.equal(sync.fetched_at, NOW + 1);
});

test('refresh_boards: doesn\'t insert an item another refresh inserted meanwhile', async () => {
    const db = fake_db();
    const gh = fake_github([issue('a', 1), issue('b', 2)]);
    // Another refresh inserts `a` while this one reads GitHub
    const graphql = gh.graphql.bind(gh);
    gh.graphql = async (q, v) => {
        if (!db.data.board_items.length) db.data.board_items.push({ _id: 'other', item_id: 'a' });
        return graphql(q, v);
    };
    const out = await refresh_boards({ gh, db, owners: ['x'], now: clock() });
    assert.equal(out.inserted, 1);
    assert.deepEqual(db.data.board_items.map(r => r.item_id).sort(), ['a', 'b']);
});

test('one_per_item: keeps the first row of each item', () => {
    const rows = [
        { _id: '1', item_id: 'a' },
        { _id: '2', item_id: 'b' },
        { _id: '3', item_id: 'a' }
    ];
    assert.deepEqual(one_per_item(rows).map(r => r._id), ['1', '2']);
});

test('refresh_boards: the first refresh makes the sync row, writes the items and records the read', async () => {
    const db = fake_db();
    const gh = fake_github([issue('a', 1), issue('b', 2)]);
    const out = await refresh_boards({ gh, db, owners: ['stevehetzl'], now: clock() });
    assert.deepEqual(out, {
        ran: true,
        rows: 2,
        inserted: 2,
        updated: 0,
        removed: 0,
        live: { runs: 0, failed: [], inserted: 1, updated: 0, removed: 0 }
    });
    assert.equal(db.data.board_items.length, 2);
    const sync = await read_sync(db);
    assert.equal(sync.id, SYNC_ID);
    assert.equal(sync.fetched_at, NOW);
    assert.equal(sync.refreshing_at, 0);
    assert.equal(sync.rows, 2);
});

test('refresh_boards: writes only what changed', async () => {
    const db = fake_db();
    await refresh_boards({ gh: fake_github([issue('a', 1), issue('b', 2)]), db, owners: ['x'], now: clock() });
    db.writes.length = 0;
    const out = await refresh_boards({
        gh: fake_github([issue('a', 1), issue('c', 3)]),
        db,
        owners: ['x'],
        force: true,
        now: clock(NOW + 1000)
    });
    const { live, ...boards } = out;
    assert.deepEqual(boards, { ran: true, rows: 2, inserted: 1, updated: 0, removed: 1 });
    // Only the live copy's meta row (the read's time) changed
    assert.deepEqual(live, { runs: 0, failed: [], inserted: 0, updated: 1, removed: 0 });
    assert.deepEqual(
        db.data.board_items.map(r => r.item_id).sort(),
        ['a', 'c']
    );
    // No write to board_items for the unchanged row
    assert.ok(!db.writes.some(([op, table]) => op === 'update' && table === 'board_items'));
});

test('refresh_boards: doesn\'t start while another runs, or when the copy is fresh', async () => {
    const running = fake_db({ board_sync: [{ _id: 's', id: SYNC_ID, fetched_at: NOW - 60_000, refreshing_at: NOW - 5_000 }] });
    const gh = fake_github([issue('a', 1)]);
    assert.deepEqual(await refresh_boards({ gh, db: running, owners: ['x'], force: true, now: clock() }), {
        ran: false,
        why: 'running'
    });
    const fresh = fake_db({ board_sync: [{ _id: 's', id: SYNC_ID, fetched_at: NOW - 2_000, refreshing_at: 0 }] });
    assert.deepEqual(await refresh_boards({ gh, db: fresh, owners: ['x'], now: clock() }), { ran: false, why: 'fresh' });
    assert.equal(gh.calls, 0);
    // The pinger's call was recorded even though it didn't refresh
    assert.equal((await read_sync(running)).pinged_at, NOW);
    assert.equal((await read_sync(fresh)).pinged_at, undefined);
    // A lock older than LOCK_MS belongs to a refresh that died
    const dead = fake_db({ board_sync: [{ _id: 's', id: SYNC_ID, fetched_at: NOW - 60_000, refreshing_at: NOW - LOCK_MS }] });
    assert.equal((await refresh_boards({ gh, db: dead, owners: ['x'], now: clock() })).ran, true);
});

test('refresh_boards: a GitHub error frees the lock, is recorded, and keeps the stored rows', async () => {
    const db = fake_db();
    await refresh_boards({ gh: fake_github([issue('a', 1)]), db, owners: ['x'], now: clock() });
    await assert.rejects(
        refresh_boards({ gh: fake_github([], { fail: 'rate limited' }), db, owners: ['x'], force: true, now: clock(NOW + 1000) }),
        /rate limited/
    );
    const sync = await read_sync(db);
    assert.equal(sync.refreshing_at, 0);
    assert.equal(sync.error, 'rate limited');
    assert.equal(sync.fetched_at, NOW);
    assert.equal(db.data.board_items.length, 1);
});

test('refresh_boards: a read with no board items never wipes the stored ones', async () => {
    const db = fake_db();
    await refresh_boards({ gh: fake_github([issue('a', 1)]), db, owners: ['x'], now: clock() });
    await assert.rejects(
        refresh_boards({ gh: fake_github([]), db, owners: ['x'], force: true, now: clock(NOW + 1000) }),
        /keeping them/
    );
    assert.equal(db.data.board_items.length, 1);
});

const REPO = 'stevehetzl/agent-console';
const runs_path = status => `/repos/${REPO}/actions/runs?${status ? `status=${status}&` : ''}per_page=100`;
const PULLS = `/repos/${REPO}/pulls?state=open&per_page=100`;
const review_run = {
    id: 901,
    path: '.github/workflows/review.yml',
    status: 'in_progress',
    head_branch: '5-thing',
    run_started_at: '2026-11-29T10:00:00Z',
    html_url: 'https://github.com/x/runs/901',
    pull_requests: [{ number: 7 }]
};
const ci_run = {
    id: 902,
    path: '.github/workflows/ci.yml',
    status: 'completed',
    conclusion: 'failure',
    head_branch: '5-thing',
    run_started_at: '2026-11-29T09:58:00Z'
};
const pull = { number: 7, head: { ref: '5-thing' }, labels: [{ name: 'agent-pr' }, { name: 'review-ok' }] };

test('refresh_boards: copies the live runs and open PRs of the boards\' repos (#81)', async () => {
    const db = fake_db();
    const rest = {
        [runs_path('in_progress')]: { workflow_runs: [review_run] },
        [runs_path('')]: { workflow_runs: [review_run, ci_run] },
        [PULLS]: [pull]
    };
    const out = await refresh_boards({ gh: fake_github([issue('a', 5)], { rest }), db, owners: ['x'], now: clock() });
    assert.deepEqual(out.live, { runs: 1, failed: [], inserted: 3, updated: 0, removed: 0 });
    const live = live_from_rows(db.data.live_pipeline, NOW);
    assert.equal(live.enabled, true);
    assert.deepEqual(live.runs, [
        {
            repo: REPO,
            id: 901,
            agent: 'review',
            status: 'in_progress',
            started_at: '2026-11-29T10:00:00Z',
            url: 'https://github.com/x/runs/901',
            pr: 7,
            issue: 5
        }
    ]);
    // not waiting on the owner, so its mergeable state isn't read (#175)
    assert.deepEqual(live.prs[REPO][7], {
        number: 7,
        head: '5-thing',
        labels: ['agent-pr', 'review-ok'],
        ci: 'failure',
        mergeable: null
    });

    // The run finished and CI passed: the run's row goes, the PR's CI is updated, nothing else
    db.writes.length = 0;
    const later = {
        [runs_path('')]: {
            workflow_runs: [{ ...ci_run, id: 903, conclusion: 'success', run_started_at: '2026-11-29T10:05:00Z' }]
        },
        [PULLS]: [pull]
    };
    const again = await refresh_boards({
        gh: fake_github([issue('a', 5)], { rest: later }),
        db,
        owners: ['x'],
        force: true,
        now: clock(NOW + 60_000)
    });
    assert.deepEqual(again.live, { runs: 0, failed: [], inserted: 0, updated: 2, removed: 1 });
    const now_live = live_from_rows(db.data.live_pipeline, NOW + 60_000);
    assert.deepEqual(now_live.runs, []);
    assert.equal(now_live.prs[REPO][7].ci, 'success');
});

test('refresh_boards: a repo GitHub won\'t read is copied as failed, and its PRs dropped', async () => {
    const db = fake_db();
    await refresh_boards({ gh: fake_github([issue('a', 5)], { rest: { [PULLS]: [pull] } }), db, owners: ['x'], now: clock() });
    const out = await refresh_boards({
        gh: fake_github([issue('a', 5)], { rest: { [PULLS]: new Error('HTTP 403') } }),
        db,
        owners: ['x'],
        force: true,
        now: clock(NOW + 1000)
    });
    assert.deepEqual(out.live.failed, [REPO]);
    const live = live_from_rows(db.data.live_pipeline, NOW + 1000);
    assert.deepEqual(live.failed, [REPO]);
    assert.deepEqual(live.prs, {});
});

test('refresh_boards: a failed write of the live copy never fails the boards\' refresh', async () => {
    const db = fake_db();
    const insert = db.insert.bind(db);
    db.insert = async (table, rows) => {
        if (table === 'live_pipeline') throw new Error('HTTP 403: the key has no access to live_pipeline');
        return insert(table, rows);
    };
    const out = await refresh_boards({ gh: fake_github([issue('a', 1)]), db, owners: ['x'], now: clock() });
    assert.equal(out.ran, true);
    assert.match(out.live_error, /no access to live_pipeline/);
    assert.equal(db.data.board_items.length, 1);
    const sync = await read_sync(db);
    assert.equal(sync.fetched_at, NOW);
    assert.equal(sync.error, '');
    assert.equal(live_from_rows(db.data.live_pipeline, NOW).enabled, false);
});
