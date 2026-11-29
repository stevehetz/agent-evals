#!/usr/bin/env node
// Collects every active project's agent runs into InvokeDB (lib/collect.mjs).
//
//   node scripts/collect.mjs [--project <slug>] [--dry-run] [--limit N]
//
// Reads INVOKEDB_API_KEY from .env.local, and GITHUB_TOKEN or the `gh` login (BOARDS_GITHUB_TOKEN,
// when set, for the owner's Project boards: it needs read:project). A project's first
// run backfills it; later runs add only what's new.

import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { collect_all } from '../lib/collect.mjs';
import { GitHub } from '../lib/github.mjs';
import { InvokeDB } from '../lib/invokedb.mjs';

const env_file = fileURLToPath(new URL('../.env.local', import.meta.url));
if (existsSync(env_file)) process.loadEnvFile(env_file);

const args = process.argv.slice(2);
const arg = name => {
    const at = args.indexOf(name);
    return at >= 0 ? args[at + 1] : undefined;
};
const dry_run = args.includes('--dry-run');
const limit = arg('--limit') === undefined ? Infinity : Number(arg('--limit'));
if (!(limit > 0)) {
    console.error('--limit takes a positive number');
    process.exit(1);
}

const started = Date.now();
const gh = new GitHub();
const summary = await collect_all({
    gh,
    // The boards (#30) need read:project, which the Actions workflow token doesn't have
    boards_gh: process.env.BOARDS_GITHUB_TOKEN ? new GitHub(process.env.BOARDS_GITHUB_TOKEN) : gh,
    db: new InvokeDB(),
    only: arg('--project'),
    dry_run,
    limit
});
console.log(
    `\n${dry_run ? 'Dry run: ' : ''}${JSON.stringify(summary)} in ${Math.round((Date.now() - started) / 1000)} s`
);
