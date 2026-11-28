#!/usr/bin/env node
// One-off (#11): seeds InvokeDB's project row and puts every row collected before projects
// existed under it. Safe to run again: it only touches rows without a project.
//
//   node scripts/setup-tables.mjs            # adds the projects table and project columns first
//   node scripts/migrations/2026-11-28-projects.mjs [--dry-run]

import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { InvokeDB } from '../../lib/invokedb.mjs';
import { INVOKEDB_PROJECT } from '../../lib/projects.mjs';
import { SOURCE } from '../../lib/parse.mjs';
import { TABLE } from '../../lib/schema.mjs';

const env_file = fileURLToPath(new URL('../../.env.local', import.meta.url));
if (existsSync(env_file)) process.loadEnvFile(env_file);

const dry_run = process.argv.includes('--dry-run');
const db = new InvokeDB();
const slug = INVOKEDB_PROJECT.project;

const projects = await db.query_all(TABLE.projects);
if (projects.some(p => p.project === slug)) {
    console.log(`projects: ${slug} exists`);
} else {
    console.log(`projects: add ${slug}`);
    if (!dry_run) await db.insert(TABLE.projects, [INVOKEDB_PROJECT]);
}

const unassigned = [{ column: 'project', op: 'empty', value: true }];
for (const table of [TABLE.runs, TABLE.work_items, TABLE.eval_cases, TABLE.eval_results]) {
    const rows = await db.query_all(table, { filters: unassigned, fields: ['project'] });
    console.log(`${table}: ${rows.length} rows without a project`);
    if (dry_run || !rows.length) continue;
    const extra = table === TABLE.runs ? { source: SOURCE } : {};
    await db.update(
        table,
        rows.map(r => ({ _id: r._id, project: slug, ...extra }))
    );
}
console.log(dry_run ? 'Dry run: nothing written.' : 'Done.');
