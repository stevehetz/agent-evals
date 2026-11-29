#!/usr/bin/env node
// One-off: the repo was renamed agent-evals → agent-console (2026-11-29). Moves the project's
// row (slug, name, repo) and every row under the old slug to the new one, including the slug
// at the start of eval_results.result_id (project:pr:<n>:<judge>:v<version>), so no PR is
// judged again. Safe to run again: it only touches rows still under the old slug.
//
//   node scripts/migrations/2026-11-29-agent-console.mjs [--dry-run]

import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { InvokeDB } from '../../lib/invokedb.mjs';
import { TABLE } from '../../lib/schema.mjs';

const env_file = fileURLToPath(new URL('../../.env.local', import.meta.url));
if (existsSync(env_file)) process.loadEnvFile(env_file);

const OLD = 'agent-evals';
const NEW = 'agent-console';
const dry_run = process.argv.includes('--dry-run');
const db = new InvokeDB();
const under_old = [{ column: 'project', op: 'eq', value: OLD }];

const projects = await db.query_all(TABLE.projects, { filters: under_old });
console.log(`projects: ${projects.length} row(s) under ${OLD}`);
if (!dry_run && projects.length) {
    await db.update(
        TABLE.projects,
        projects.map(p => ({
            _id: p._id,
            project: NEW,
            name: p.name === OLD ? NEW : p.name,
            repo: p.repo === `stevehetzl/${OLD}` ? `stevehetzl/${NEW}` : p.repo
        }))
    );
}

for (const table of [TABLE.runs, TABLE.work_items, TABLE.eval_cases, TABLE.eval_results, TABLE.labels]) {
    const fields = table === TABLE.eval_results ? ['project', 'result_id'] : ['project'];
    const rows = await db.query_all(table, { filters: under_old, fields });
    console.log(`${table}: ${rows.length} rows under ${OLD}`);
    if (dry_run || !rows.length) continue;
    await db.update(
        table,
        rows.map(r => ({
            _id: r._id,
            project: NEW,
            ...(table === TABLE.eval_results && String(r.result_id).startsWith(`${OLD}:`)
                ? { result_id: NEW + String(r.result_id).slice(OLD.length) }
                : {})
        }))
    );
}
console.log(dry_run ? 'Dry run: nothing written.' : 'Done.');
