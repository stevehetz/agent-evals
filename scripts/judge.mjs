#!/usr/bin/env node
// Runs the LLM judges (lib/judges.mjs) over every active project's finished agent PRs and
// writes their results to `eval_results` (#5). Idempotent: a PR already judged by a judge's
// current version is skipped, so a run only judges what's new.
//
//   node scripts/judge.mjs [--project <slug>] [--pr N] [--limit N] [--dry-run]
//   node scripts/judge.mjs --sample-labels N [--project <slug>]
//
// --limit: at most N PRs this run (newest first). --dry-run: builds the prompts and prints
// their sizes, calls no model and writes nothing. --sample-labels: adds N PRs to the `labels`
// table for the owner to label by hand in InvokeDB (one row per judge, `passed` empty).
//
// Reads INVOKEDB_API_KEY (read-write) and ANTHROPIC_API_KEY from .env.local, and GITHUB_TOKEN
// or the `gh` login.

import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { anthropic, ask_json } from '../lib/anthropic.mjs';
import { GitHub, map_limit } from '../lib/github.mjs';
import { InvokeDB } from '../lib/invokedb.mjs';
import {
    JUDGES,
    JUDGE_MODEL,
    cannot_judge,
    cost_usd,
    diff_text,
    done_when_items,
    judge_row,
    label_rows,
    pending,
    pick_for_labels,
    read_answer,
    result_row,
    system_prompt,
    user_prompt
} from '../lib/judges.mjs';
import { active_projects, is_replay_project } from '../lib/projects.mjs';
import { strip_marker } from '../lib/replay.mjs';
import { TABLE } from '../lib/schema.mjs';

const env_file = fileURLToPath(new URL('../.env.local', import.meta.url));
if (existsSync(env_file)) process.loadEnvFile(env_file);

const args = process.argv.slice(2);
const arg = name => {
    const at = args.indexOf(name);
    return at >= 0 ? args[at + 1] : undefined;
};
const number_arg = name => {
    const v = arg(name);
    if (v === undefined) return undefined;
    const n = Number(v);
    if (!(Number.isInteger(n) && n > 0)) {
        console.error(`${name} takes a positive whole number`);
        process.exit(1);
    }
    return n;
};
const dry_run = args.includes('--dry-run');
const only = arg('--project');
const only_pr = number_arg('--pr');
const limit = number_arg('--limit') ?? Infinity;
const sample = number_arg('--sample-labels');

const gh = new GitHub();
const db = new InvokeDB();
const projects = active_projects(await db.query_all(TABLE.projects)).filter(
    p => !only || p.project === only
);
if (only && projects.length === 0) {
    console.error(`No active project ${only}`);
    process.exit(1);
}

if (sample) {
    await sample_labels(sample);
} else {
    await judge_all();
}

async function judge_all() {
    const client = dry_run ? null : anthropic();
    if (!dry_run) await save_judges();
    const started = Date.now();
    const total = { prs: 0, results: 0, skipped: 0, failed: 0, cost_usd: 0 };
    let left = limit;
    for (const p of projects) {
        if (left <= 0) break;
        const items = await db.query_all(TABLE.work_items, {
            filters: [{ column: 'project', op: 'eq', value: p.project }]
        });
        const done = (
            await db.query_all(TABLE.eval_results, {
                filters: [{ column: 'project', op: 'eq', value: p.project }],
                fields: ['result_id']
            })
        ).map(r => r.result_id);
        // The replay project (#106): only replayed cases, each judged against its case's issue
        let todo = pending(items, done, p.project, { replays_only: is_replay_project(p) }).filter(
            x => !only_pr || x.item.pr === only_pr
        );
        todo = todo.slice(0, left);
        left -= todo.length;
        console.log(`${p.project}: ${todo.length} PRs to judge`);
        const results = await map_limit(todo, 3, x => judge_pr(client, p, x));
        for (const r of results) {
            total.prs++;
            total.results += r.rows.length;
            total.skipped += r.skipped;
            total.failed += r.failed;
            total.cost_usd += r.rows.reduce((s, row) => s + (row.cost_usd || 0), 0);
        }
    }
    total.cost_usd = Math.round(total.cost_usd * 10000) / 10000;
    console.log(
        `\n${dry_run ? 'Dry run: ' : ''}${JSON.stringify(total)} in ${Math.round((Date.now() - started) / 1000)} s`
    );
    if (total.failed) process.exitCode = 1;
}

/** Judges one PR with the judges it still needs and writes their results. */
async function judge_pr(client, project, { item, judges }) {
    const out = { rows: [], skipped: 0, failed: 0 };
    let subject;
    try {
        subject = await load_subject(project, item, judges);
    } catch (e) {
        console.error(`  #${item.pr}: couldn't read it from GitHub: ${e.message}`);
        out.failed = judges.length;
        return out;
    }
    for (const judge of judges) {
        const at = new Date().toISOString();
        const why_not = cannot_judge(judge, subject);
        if (why_not) {
            out.rows.push(
                result_row({
                    project: project.project,
                    pr: item.pr,
                    item,
                    judge,
                    judged: { reasoning: why_not },
                    model: null,
                    cost: 0,
                    at
                })
            );
            out.skipped++;
            continue;
        }
        const system = system_prompt(judge);
        const user = user_prompt(judge, subject);
        if (dry_run) {
            console.log(
                `  #${item.pr} ${judge.judge}: ${system.length + user.length} characters` +
                    (subject.diff.omitted.length ? `, ${subject.diff.omitted.length} files not shown` : '')
            );
            continue;
        }
        // An API error (network, rate limit, key) costs nothing and is retried next run. Any
        // answer that came back was paid for, so it's saved even when it can't be used (a
        // refusal, a cut-off or broken answer, one that breaks the rules): a PR whose answer
        // keeps failing must not be asked again every hour (judged again at the next version).
        let res;
        try {
            res = await ask_json(client, {
                model: JUDGE_MODEL,
                system,
                user,
                schema: judge.schema
            });
        } catch (e) {
            console.error(`  #${item.pr} ${judge.judge}: ${e.message}`);
            out.failed++;
            continue;
        }
        {
            const cost = cost_usd(JUDGE_MODEL, res.usage);
            let judged;
            if (res.refused) {
                judged = { reasoning: `The model declined to judge it (${res.category ?? 'no category'}).` };
            } else if (res.unusable) {
                judged = { reasoning: `The judge's answer couldn't be used: ${res.unusable}.` };
            } else {
                try {
                    judged = read_answer(judge, res.answer, subject);
                } catch (e) {
                    judged = { reasoning: `The judge's answer couldn't be used: ${e.message}.` };
                }
            }
            out.rows.push(
                result_row({
                    project: project.project,
                    pr: item.pr,
                    item,
                    judge,
                    judged,
                    model: res.model,
                    cost,
                    at
                })
            );
            const verdict = judged.passed === null || judged.passed === undefined ? 'no score' : judged.passed ? 'pass' : 'fail';
            console.log(
                `  #${item.pr} ${judge.judge}: ${verdict} (${judged.score ?? '–'}), $${cost}` +
                    (verdict === 'no score' ? ` (${judged.reasoning})` : '')
            );
        }
    }
    if (!dry_run && out.rows.length) {
        try {
            await db.insert(TABLE.eval_results, out.rows);
        } catch (e) {
            console.error(`  #${item.pr}: couldn't save its results: ${e.message}`);
            out.failed += out.rows.length;
            out.rows = [];
        }
    }
    return out;
}

/**
 * What the judges read about a PR: its issue, the owner's comments, its diff, AGENTS.md. A
 * replayed case's issue is read without its marker line, as the case's issue was.
 */
async function load_subject(project, item, judges) {
    const repo = project.repo;
    const replay = is_replay_project(project);
    const owner = repo.split('/')[0].toLowerCase();
    const pr = await gh.json(`/repos/${repo}/pulls/${item.pr}`);
    const files = await gh.list(`/repos/${repo}/pulls/${item.pr}/files`);
    let issue = null;
    let owner_comments = [];
    if (item.issue) {
        const i = await gh.json(`/repos/${repo}/issues/${item.issue}`);
        issue = { number: i.number, title: i.title, body: replay ? strip_marker(i.body) : (i.body ?? '') };
        const comments = await gh.list(`/repos/${repo}/issues/${item.issue}/comments`);
        owner_comments = comments
            .filter(c => c.user?.login?.toLowerCase() === owner)
            .map(c => c.body ?? '');
    }
    let agents_md = null;
    if (judges.some(j => j.uses.agents_md)) {
        const res = await gh.request(
            `/repos/${repo}/contents/AGENTS.md?ref=${encodeURIComponent(pr.base.sha)}`,
            { accept: 'application/vnd.github.raw' }
        );
        if (res.ok) agents_md = await res.text();
        else if (res.status !== 404) throw new Error(`AGENTS.md: HTTP ${res.status}`);
    }
    return {
        repo,
        pr: { number: pr.number, title: pr.title, body: pr.body ?? '' },
        issue,
        owner_comments,
        diff: diff_text(files),
        agents_md,
        done_when: issue ? done_when_items(issue.body) : []
    };
}

/** Writes each judge's current version to `judges` once. */
async function save_judges() {
    const have = await db.query_all(TABLE.judges, { fields: ['judge', 'version'] });
    const known = new Set(have.map(r => `${r.judge}:${r.version}`));
    const rows = JUDGES.filter(j => !known.has(`${j.judge}:${j.version}`)).map(judge_row);
    if (rows.length) {
        await db.insert(TABLE.judges, rows);
        console.log(`Saved ${rows.map(r => `${r.judge} v${r.version}`).join(', ')} to judges`);
    }
}

/** Adds `n` PRs per project to `labels` for the owner to label. */
async function sample_labels(n) {
    // replays aren't hand-labelled: the labels measure the judges on real work
    for (const p of projects.filter(p => !is_replay_project(p))) {
        const filters = [{ column: 'project', op: 'eq', value: p.project }];
        const items = await db.query_all(TABLE.work_items, { filters });
        const labelled = (await db.query_all(TABLE.labels, { filters, fields: ['pr'] })).map(r => r.pr);
        const picked = pick_for_labels(items, labelled, n);
        const rows = [];
        for (const item of picked) {
            const pr = await gh.json(`/repos/${p.repo}/pulls/${item.pr}`);
            rows.push(...label_rows({ project: p.project, item, title: pr.title, url: pr.html_url }));
        }
        console.log(`${p.project}: ${picked.length} PRs to label (${picked.map(i => `#${i.pr}`).join(', ')})`);
        if (!dry_run && rows.length) await db.insert(TABLE.labels, rows);
    }
}
