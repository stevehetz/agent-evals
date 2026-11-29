// Keeps InvokeDB's copy of the boards current (#77): reads every board from GitHub
// (lib/boards-fetch.mjs) and writes only what changed into `board_items`, with the time of the
// read and a lock in the one `board_sync` row. Called from the server (the Work page when its
// copy is old, and /api/boards/refresh, which the Mac mini's pinger calls every minute); never
// from a browser. The rules (when to refresh, the lock, what to write) are in lib/boards.mjs.

import { fetch_board_items } from './boards-fetch.mjs';
import { can_replace, diff_rows, may_refresh } from './boards.mjs';
import { TABLE } from './schema.mjs';

/** The `board_sync` row's `id`. */
export const SYNC_ID = 'boards';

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
 * @param {{
 *   gh: { graphql: (query: string, variables: object) => Promise<any> },
 *   db: { query_all: Function, insert: Function, update: Function, delete: Function },
 *   owners: string[],
 *   force?: boolean,
 *   now?: () => number
 * }} o
 */
export async function refresh_boards({ gh, db, owners, force = false, now = Date.now }) {
    const started = now();
    let sync = await read_sync(db);
    // The pinger's call is recorded whether or not it starts a refresh, so the admin page can
    // tell it's alive
    if (force && sync) await db.update(TABLE.board_sync, [{ _id: sync._id, pinged_at: started }]);
    if (!may_refresh(sync, started, { force })) {
        return { ran: false, why: Number(sync?.refreshing_at) ? 'running' : 'fresh' };
    }

    // The lock: stamp it, read it back, and stand down if another refresh stamped it after us
    if (sync) await db.update(TABLE.board_sync, [{ _id: sync._id, refreshing_at: started }]);
    else {
        await db.insert(TABLE.board_sync, [
            { id: SYNC_ID, fetched_at: 0, refreshing_at: started, pinged_at: force ? started : 0, rows: 0, error: '' }
        ]);
    }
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
        if (insert.length) await db.insert(TABLE.board_items, insert);
        if (update.length) await db.update(TABLE.board_items, update);
        if (remove.length) await db.delete(TABLE.board_items, remove);
        await db.update(TABLE.board_sync, [
            { _id: sync._id, fetched_at: now(), refreshing_at: 0, rows: fresh.length, error: '' }
        ]);
        return { ran: true, rows: fresh.length, inserted: insert.length, updated: update.length, removed: remove.length };
    } catch (e) {
        const error = String(e instanceof Error ? e.message : e).slice(0, 500);
        await db.update(TABLE.board_sync, [{ _id: sync._id, refreshing_at: 0, error }]).catch(() => {});
        throw e;
    }
}
