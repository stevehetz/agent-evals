#!/usr/bin/env node
// Work's view in the terminal (#83): Needs you, In Progress and each board's next Todo items,
// from InvokeDB's copy of the boards (`board_items` + `board_sync`, #77) and of the live
// pipeline (`live_pipeline`, #81: where held PRs stand). Reads only; no
// GitHub calls (the Mac mini's pinger keeps the copy current).
//
//   npm run status [-- --board <n>] [-- --all] [-- --json]
//
// --board: one board. --all: every Todo item (else the next few per board). --json: the view
// as JSON. Reads INVOKEDB_API_KEY (any key that reads the boards' tables; `live_pipeline` is optional) from .env.local.

import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { one_per_item, read_sync } from '../lib/boards-sync.mjs';
import { InvokeDB } from '../lib/invokedb.mjs';
import { live_from_rows } from '../lib/live-copy.mjs';
import { TABLE } from '../lib/schema.mjs';
import { format_status, parse_args, status_view, USAGE } from '../lib/status.mjs';

const env_file = fileURLToPath(new URL('../.env.local', import.meta.url));
if (existsSync(env_file)) process.loadEnvFile(env_file);

const args = parse_args(process.argv.slice(2));
if (args.error) {
    console.error(args.error);
    process.exit(2);
}
if (args.help) {
    console.log(USAGE);
    process.exit(0);
}

try {
    const db = new InvokeDB();
    // the live copy (#81) says where held PRs stand (#175); without it, their labels alone do
    const [rows, sync, live_rows] = await Promise.all([
        db.query_all(TABLE.board_items),
        read_sync(db),
        db.query_all(TABLE.live_pipeline).catch(() => [])
    ]);
    const live = live_from_rows(live_rows, Date.now());
    const view = status_view(one_per_item(rows), sync, { board: args.board, all: args.all, live });
    console.log(args.json ? JSON.stringify(view, null, 2) : format_status(view));
} catch (e) {
    console.error(`status: ${e instanceof Error ? e.message : e}`);
    process.exit(1);
}
