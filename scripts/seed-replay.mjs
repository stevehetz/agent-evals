#!/usr/bin/env node
// Seeds a replay dataset (#108 step 3, part of #86): picks ~10 past issues of a project whose
// agent PR merged, didn't escape and passed every judge (lib/replay.mjs `replay_candidates`,
// spread across kinds and sizes by `pick_cases`) and writes them to `eval_cases` as `case_row`s.
//
//   node scripts/seed-replay.mjs [--dataset replay-v1] [--project agent-console] [--n 10] [--dry-run]
//
// Refuses when the dataset already has cases (a dataset is fixed once replays ran against it;
// make a new one, e.g. replay-v2). --dry-run prints the picked cases and writes nothing.
// Reads INVOKEDB_API_KEY (writing needs the read-write key) from .env.local; GitHub through `gh`
// (the issues' text and labels, the PRs' base commits).

import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { escape_rate } from '../lib/escapes.mjs';
import { InvokeDB } from '../lib/invokedb.mjs';
import { DATASET_VERSION, DEFAULT_PROJECT, case_row, pick_cases, replay_candidates } from '../lib/replay.mjs';
import { TABLE } from '../lib/schema.mjs';

const env_file = fileURLToPath(new URL('../.env.local', import.meta.url));
if (existsSync(env_file)) process.loadEnvFile(env_file);

const argv = process.argv.slice(2);
const opt = (name, fallback) => {
    const at = argv.indexOf(name);
    return at >= 0 && argv[at + 1] ? argv[at + 1] : fallback;
};
const dataset = opt('--dataset', DATASET_VERSION);
const project = opt('--project', DEFAULT_PROJECT);
const n = Number(opt('--n', '10'));
const dry_run = argv.includes('--dry-run');
if (!Number.isInteger(n) || n < 1) {
    console.error('--n must be a positive whole number');
    process.exit(2);
}

const gh = args => JSON.parse(execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }));

const db = new InvokeDB();
const [projects, existing] = await Promise.all([db.query_all(TABLE.projects), db.query_all(TABLE.eval_cases)]);
const row = projects.find(p => p.project === project);
if (!row?.repo) {
    console.error(`No project "${project}" with a repo in the projects table`);
    process.exit(1);
}
const already = existing.filter(c => c.dataset === dataset);
if (already.length) {
    console.error(`${dataset} already has ${already.length} cases; seed a new dataset instead (--dataset)`);
    process.exit(1);
}

const [work_items, eval_results] = await Promise.all([
    db.query_all(TABLE.work_items),
    db.query_all(TABLE.eval_results)
]);
const items = work_items.filter(i => i.project === project);
const escapes = escape_rate(items, { days: 0 }).escapes;

const repo = row.repo;
const issues = gh(['issue', 'list', '-R', repo, '--state', 'closed', '--limit', '1000', '--json', 'number,title,body,labels']).map(
    i => ({ number: i.number, title: i.title, body: i.body, labels: i.labels.map(l => l.name) })
);
const prs = gh(['pr', 'list', '-R', repo, '--state', 'merged', '--limit', '1000', '--json', 'number,baseRefOid']).map(p => ({
    number: p.number,
    base_sha: p.baseRefOid
}));

// A case needs its PR's base commit to replay from (the runner refuses one without it), and a
// dataset can't be reseeded, so leave those out rather than write a dead case
const all = replay_candidates(items, eval_results, escapes, { project, repo, issues, prs });
const candidates = all.filter(c => c.base_sha);
const picked = pick_cases(candidates, n);
const no_base = all.length - candidates.length;
console.log(
    `${project}: ${candidates.length} candidates${no_base ? ` (${no_base} left out: no base commit)` : ''}, picked ${picked.length} for ${dataset}`
);
for (const c of picked) {
    console.log(`  ${repo}#${c.issue} (PR #${c.pr}, ${c.tags.kind}/${c.tags.size ?? '?'}): ${c.title}`);
}
if (!picked.length) process.exit(1);
if (dry_run) {
    console.log('--dry-run: nothing written');
    process.exit(0);
}

await db.insert(
    TABLE.eval_cases,
    // case_row's id always says replay-v1 (lib/replay.mjs `case_id`); name the dataset seeded
    picked.map(c => ({ ...case_row(c, dataset), case_id: `${dataset}:${c.repo}#${c.issue}`, project }))
);
console.log(`Wrote ${picked.length} cases to eval_cases (${dataset})`);
