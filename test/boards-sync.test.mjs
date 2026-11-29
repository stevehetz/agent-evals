import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BOARD_ITEMS_QUERY, BOARDS_QUERY, NEEDS_OWNER_QUERY } from '../lib/boards-fetch.mjs';
import { LOCK_SETTLE_MS, one_per_item, read_sync, refresh_boards as refresh_real, SYNC_ID } from '../lib/boards-sync.mjs';
import { LOCK_MS } from '../lib/boards.mjs';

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

/** A fake GitHub with one board holding `items`, or one that fails. */
function fake_github(items, { fail = null } = {}) {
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
        }
    };
}

/** A fake InvokeDB: tables in memory, `_id`s handed out, every write recorded. */
function fake_db(tables = {}) {
    let next = 1;
    const data = { board_items: [], board_sync: [], ...structuredClone(tables) };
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
    assert.deepEqual(out, { ran: true, rows: 2, inserted: 2, updated: 0, removed: 0 });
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
    assert.deepEqual(out, { ran: true, rows: 2, inserted: 1, updated: 0, removed: 1 });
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
