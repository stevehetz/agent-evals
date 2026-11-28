#!/usr/bin/env node
// Collects the InvokeDB agent pipeline's runs into InvokeDB (lib/collect.mjs).
//
//   node scripts/collect.mjs [--dry-run] [--limit N]
//
// Reads INVOKEDB_API_KEY from .env.local, and GITHUB_TOKEN or the `gh` login. The first run
// backfills everything; later runs add only what's new.

import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { collect } from '../lib/collect.mjs';
import { GitHub } from '../lib/github.mjs';
import { InvokeDB } from '../lib/invokedb.mjs';

const env_file = fileURLToPath(new URL('../.env.local', import.meta.url));
if (existsSync(env_file)) process.loadEnvFile(env_file);

const args = process.argv.slice(2);
const dry_run = args.includes('--dry-run');
const limit_at = args.indexOf('--limit');
const limit = limit_at >= 0 ? Number(args[limit_at + 1]) : Infinity;
if (!(limit > 0)) {
    console.error('--limit takes a positive number');
    process.exit(1);
}

const started = Date.now();
const summary = await collect({ gh: new GitHub(), db: new InvokeDB(), dry_run, limit });
console.log(
    `${dry_run ? 'Dry run: ' : ''}${JSON.stringify(summary)} in ${Math.round((Date.now() - started) / 1000)} s`
);
