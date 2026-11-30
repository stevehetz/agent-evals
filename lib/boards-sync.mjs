// Keeps InvokeDB's copy of the boards current (#77): reads every board from GitHub
// (lib/boards-fetch.mjs) and writes only what changed into `board_items`, with the time of the
// read and a lock in the one `board_sync` row. Called from the server (the Work page when its
// copy is old, and /api/boards/refresh, which the Mac mini's pinger calls every minute); never
// from a browser. The rules (when to refresh, the lock, what to write) are in lib/boards.mjs.
// The same refresh copies the live pipeline (runs in progress, open PRs and their CI) of the
// repos on the boards into `live_pipeline` (#81, lib/live-copy.mjs).

import { fetch_board_items } from './boards-fetch.mjs';
import { can_replace, diff_rows, may_refresh } from './boards.mjs';
import { refresh_live } from './live-copy.mjs';
import { TABLE } from './schema.mjs';

/** The `board_sync` row's `id`. */
export const SYNC_ID = 'boards';

/**
 * How long a refresh waits after stamping the lock before reading it back. InvokeDB has no
 * conditional update, so two refreshes that both found the lock free can both stamp it; the
 * one that stamped last wins, and the wait lets the other see that and stand down. It needs to
 * be longer than a refresh takes from its first read to its stamp (two InvokeDB calls).
 */
export const LOCK_SETTLE_MS = 1_000;

const wait = (/** @type {number} */ ms) => new Promise(resolve => setTimeout(resolve, ms));

/** The `board_sync` row, or null when there's none yet. */
export async function read_sync(db) {
    const rows = await db.query_all(TABLE.board_sync);
    return rows.find(r => r.id === SYNC_ID) ?? null;
}

/**
 * Refreshes the copy if it may (`may_refresh`): takes the lock, reads GitHub, writes the
 * changes, and records the read's time. Returns what it did: `{ ran: false, why }` when it
 * didn't start (another refresh is running, or the copy is already fresh), else the counts.
 * A GitHub or InvokeDB error releases the lock, is recorded in `board_sync.error` and thrown.
 * The live pipeline's copy (#81) is refreshed after the boards; its errors never fail the
 * boards' refresh (they're returned as `live_error`, and Work falls back to the labels).
 * @param {{
 *   gh: { graphql: (query: string, variables: object) => Promise<any>, json: (path: string) => Promise<any> },
 *   db: { query_all: Function, insert: Function, update: Function, delete: Function },
 *   owners: string[],
 *   ci_workflows?: Record<string, string[]>,
 *   force?: boolean,
 *   now?: () => number,
 *   sleep?: (ms: number) => Promise<unknown>
 * }} o
 */
export async function refresh_boards({
    gh,
    db,
    owners,
    ci_workflows = {},
    force = false,
    now = Date.now,
    sleep = wait
}) {
    const started = now();
    let sync = await read_sync(db);
    // The pinger's call is recorded whether or not it starts a refresh, so the admin page can
    // tell it's alive
    if (force && sync) await db.update(TABLE.board_sync, [{ _id: sync._id, pinged_at: started }]);
    if (!may_refresh(sync, started, { force })) {
        return { ran: false, why: Number(sync?.refreshing_at) ? 'running' : 'fresh' };
    }

    // The lock: stamp it, wait for any refresh that found it free too to stamp it as well, read
    // it back, and stand down if another refresh stamped it after us. Two that stamp in the same
    // millisecond can both go on; the inserts below are idempotent for that case.
    if (sync) await db.update(TABLE.board_sync, [{ _id: sync._id, refreshing_at: started }]);
    else {
        await db.insert(TABLE.board_sync, [
            { id: SYNC_ID, fetched_at: 0, refreshing_at: started, pinged_at: force ? started : 0, rows: 0, error: '' }
        ]);
    }
    await sleep(LOCK_SETTLE_MS);
    sync = await read_sync(db);
    if (!sync || Number(sync.refreshing_at) !== started) return { ran: false, why: 'running' };

    try {
        const fresh = await fetch_board_items(gh, owners);
        const stored = await db.query_all(TABLE.board_items);
        if (!can_replace(stored, fresh)) {
            throw new Error(
                `read no board items while ${stored.length} are stored: the token can't see the boards (it needs read:project); keeping them`
            );
        }
        const { insert, update, remove } = diff_rows(stored, fresh);
        // Read the copy again just before inserting, so a refresh that got past the lock with
        // this one doesn't insert the same new items twice
        const insert_now = insert.length ? new_items(await db.query_all(TABLE.board_items), insert) : [];
        if (insert_now.length) await db.insert(TABLE.board_items, insert_now);
        if (update.length) await db.update(TABLE.board_items, update);
        if (remove.length) await db.delete(TABLE.board_items, remove);
        const repos = [...new Set(fresh.map(r => r.repo).filter(Boolean))].sort();
        let live = null;
        let live_error = null;
        try {
            live = await refresh_live({ gh, db, table: TABLE.live_pipeline, repos, ci_workflows, now });
        } catch (e) {
            live_error = String(e instanceof Error ? e.message : e).slice(0, 500);
        }
        await db.update(TABLE.board_sync, [
            { _id: sync._id, fetched_at: now(), refreshing_at: 0, rows: fresh.length, error: '' }
        ]);
        return {
            ran: true,
            rows: fresh.length,
            inserted: insert_now.length,
            updated: update.length,
            removed: remove.length,
            ...(live_error ? { live_error } : { live })
        };
    } catch (e) {
        const error = String(e instanceof Error ? e.message : e).slice(0, 500);
        await db.update(TABLE.board_sync, [{ _id: sync._id, refreshing_at: 0, error }]).catch(() => {});
        throw e;
    }
}

/** The rows of `insert` whose item isn't in `stored` (yet). */
function new_items(stored, insert) {
    const have = new Set(stored.map(r => r.item_id));
    return insert.filter(r => !have.has(r.item_id));
}

/** The stored rows with one row per item (the first), in case two refreshes inserted it. */
export function one_per_item(rows) {
    const seen = new Set();
    return rows.filter(r => !seen.has(r.item_id) && seen.add(r.item_id));
}
