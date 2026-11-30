#!/usr/bin/env node
// The replay runner (#105, part of #86): replays each case of a dataset in the sandbox
// (stevehetzl/pipeline-sandbox, private) under a candidate agent-pipeline ref and model.
//
//   npm run replay -- --dataset replay-v1 --label <name> --ref <agent-pipeline ref>
//                     [--model <id>] [--case <case id>] [--timeout <minutes>] [--dry-run]
//
// For each case, one at a time: push the source repo's tree at the case's base commit to
// `replay/<label>/<case>` in the sandbox (a fresh commit, no history; the source's workflows
// and `.env*` files left out, the sandbox's own workflows in, their agent-pipeline callers on
// `--ref` and, where the reusable workflow takes one, `model: <--model>`), open the case's issue
// there (with a `replay:<label>:<case>` marker line), dispatch `implement.yml` on the branch, wait
// for it and for the review of its PR, and print one line. A dispatched workflow runs the
// branch's own workflow files, which is how a candidate ref is tried without touching `main`.
//
// Writes only to the sandbox: never pushes to or opens anything in a source repo, and copies
// no secret or `.env*` file. Pushing workflow files needs a token with the `workflow` scope (the
// owner's `gh`: `gh auth refresh -s workflow`). --dry-run prints every step and does nothing
// (it still reads the cases, and the sandbox's workflows when `gh` can).
//
// Reads INVOKEDB_API_KEY (the read-only key is enough) from .env.local; GitHub through `gh`.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { InvokeDB } from '../lib/invokedb.mjs';
import {
    PIPELINE_REPO,
    REPLAY_USAGE,
    SANDBOX_REPO,
    case_line,
    declares_input,
    dropped_paths,
    parse_replay_args,
    pr_for_issue,
    read_case,
    replay_branch,
    replay_commit_message,
    replay_issue,
    replay_marker,
    review_verdict,
    rewrite_callers
} from '../lib/replay.mjs';
import { TABLE } from '../lib/schema.mjs';

const env_file = fileURLToPath(new URL('../.env.local', import.meta.url));
if (existsSync(env_file)) process.loadEnvFile(env_file);

const args = parse_replay_args(process.argv.slice(2));
if ('error' in args) {
    console.error(args.error);
    process.exit(2);
}
if (args.help) {
    console.log(REPLAY_USAGE);
    process.exit(0);
}
const label = /** @type {string} */ (args.label);
const ref = /** @type {string} */ (args.ref);
const POLL_MS = 30_000;
const SANDBOX_URL = `https://github.com/${SANDBOX_REPO}.git`;

/** @param {string} cmd @param {string[]} argv @param {{ input?: string, cwd?: string }} [o] */
function run(cmd, argv, o = {}) {
    return execFileSync(cmd, argv, {
        encoding: 'utf8',
        input: o.input,
        cwd: o.cwd,
        maxBuffer: 256 * 1024 * 1024,
        stdio: ['pipe', 'pipe', 'pipe']
    }).trim();
}
/** @param {string[]} argv @param {string} [input] */
const gh = (argv, input) => run('gh', argv, { input });
/** @param {string[]} argv */
const gh_json = argv => JSON.parse(gh(argv) || 'null');
/** git with `gh` as its credential helper, in `dir` */
const git = (/** @type {string} */ dir, /** @type {string[]} */ argv, /** @type {string} */ input) =>
    run('git', ['-c', 'credential.helper=', '-c', 'credential.helper=!gh auth git-credential', ...argv], {
        cwd: dir,
        input
    });
const error_text = (/** @type {any} */ e) =>
    String(e?.stderr || e?.message || e)
        .trim()
        .split('\n')
        .slice(-3)
        .join(' ');
const sleep = (/** @type {number} */ ms) => new Promise(r => setTimeout(r, ms));
const content_of = (/** @type {string} */ repo, /** @type {string} */ path, /** @type {string} */ at) =>
    Buffer.from(
        gh(['api', `repos/${repo}/contents/${path}${at ? `?ref=${encodeURIComponent(at)}` : ''}`, '-q', '.content']),
        'base64'
    ).toString('utf8');

// ---- What every case shares: the cases, and the sandbox's workflows rewritten ----

const db = new InvokeDB();
const rows = (
    await db.query_all(TABLE.eval_cases, {
        filters: [{ column: 'dataset', op: 'eq', value: args.dataset }]
    })
)
    .filter(r => !args.case || r.case_id === args.case)
    .sort((a, b) => String(a.case_id).localeCompare(String(b.case_id)));
if (rows.length === 0) {
    console.error(`No cases in ${args.dataset}${args.case ? ` with case_id ${args.case}` : ''}`);
    process.exit(1);
}

/** Whether `path` in agent-pipeline at the ref declares a `model` input (read once each) */
const takes = new Map();
function takes_model(/** @type {string} */ path) {
    if (!takes.has(path)) {
        let yes = false;
        if (/\.ya?ml$/.test(path)) {
            try {
                yes = declares_input(content_of(PIPELINE_REPO, path, ref), 'model');
            } catch (e) {
                if (!args.dry_run) throw new Error(`can't read ${PIPELINE_REPO}/${path}@${ref}: ${error_text(e)}`);
                console.log(`  (can't read ${PIPELINE_REPO}/${path}@${ref}, so its model input is unknown)`);
            }
        }
        takes.set(path, yes);
    }
    return takes.get(path);
}

/** @type {Array<{ path: string, text: string, callers: import('../lib/replay.mjs').CallerChange[] }> | null} */
let workflows = null;
let workflows_error = '';
try {
    const listing = gh_json(['api', `repos/${SANDBOX_REPO}/contents/.github/workflows`]);
    workflows = listing
        .filter((/** @type {any} */ f) => f.type === 'file' && /\.ya?ml$/.test(f.name))
        .map((/** @type {any} */ f) => {
            const { text, callers } = rewrite_callers(content_of(SANDBOX_REPO, f.path, ''), {
                ref,
                model: args.model,
                takes_model
            });
            return { path: f.path, text, callers };
        });
} catch (e) {
    workflows_error = error_text(e);
    if (!args.dry_run) {
        console.error(`Can't read ${SANDBOX_REPO}'s workflows: ${workflows_error}`);
        process.exit(1);
    }
}

console.log(
    `${args.dry_run ? 'Dry run: would replay' : 'Replaying'} ${rows.length} case(s) of ${args.dataset} ` +
        `as ${label}: ${PIPELINE_REPO}@${ref}${args.model ? `, model ${args.model}` : ''}, in ${SANDBOX_REPO}`
);
if (workflows) {
    console.log('Workflows (from the sandbox\'s main, on every branch):');
    for (const w of workflows) {
        if (w.callers.length === 0) console.log(`  ${w.path}: as is`);
        for (const c of w.callers)
            console.log(
                `  ${w.path}: ${c.path}@${c.from} → @${c.to}` + (c.model ? `, model ${c.model}` : '')
            );
    }
} else {
    console.log(`Workflows: can't read ${SANDBOX_REPO}'s (${workflows_error}); a real run reads and rewrites them`);
}
console.log('');

// ---- Each case ----

/** @param {string} branch */
function branch_exists(branch) {
    try {
        gh(['api', `repos/${SANDBOX_REPO}/branches/${branch.split('/').map(encodeURIComponent).join('/')}`]);
        return true;
    } catch (e) {
        if (/HTTP 404/.test(error_text(e))) return false;
        throw e;
    }
}

/** The tree pushed for a case: the source at its base, minus dropped paths, plus the workflows */
function push_tree(/** @type {import('../lib/replay.mjs').ReplayCase} */ c, /** @type {string} */ branch) {
    const dir = mkdtempSync(join(tmpdir(), 'replay-'));
    try {
        git(dir, ['init', '-q']);
        git(dir, ['fetch', '-q', '--depth=1', '--no-tags', `https://github.com/${c.repo}.git`, c.base_sha]);
        git(dir, ['read-tree', 'FETCH_HEAD']);
        const drop = dropped_paths(git(dir, ['ls-files', '-z']).split('\0').filter(Boolean));
        if (drop.length)
            git(dir, ['update-index', '--force-remove', '-z', '--stdin'], drop.join('\0') + '\0');
        for (const w of /** @type {NonNullable<typeof workflows>} */ (workflows)) {
            const blob = git(dir, ['hash-object', '-w', '--stdin'], w.text);
            git(dir, ['update-index', '--add', '--cacheinfo', `100644,${blob},${w.path}`]);
        }
        const tree = git(dir, ['write-tree']);
        const commit = git(dir, ['commit-tree', tree, '-F', '-'], replay_commit_message(c, label));
        git(dir, ['push', '-q', SANDBOX_URL, `${commit}:refs/heads/${branch}`]);
        return drop.length;
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

/** Polls `check` until it returns a value or the deadline passes */
async function wait_for(/** @type {() => any} */ check, /** @type {number} */ deadline) {
    for (;;) {
        const v = check();
        if (v) return v;
        if (Date.now() + POLL_MS > deadline) return null;
        await sleep(POLL_MS);
    }
}

/** The runs of a workflow on a branch, newest first */
const runs_on = (/** @type {string} */ workflow, /** @type {string} */ branch) =>
    gh_json([
        'run', 'list', '-R', SANDBOX_REPO, '--workflow', workflow, '--branch', branch,
        '--json', 'databaseId,status,conclusion,createdAt', '--limit', '10'
    ]);

/** @param {import('../lib/replay.mjs').ReplayCase} c */
async function replay(c) {
    const branch = replay_branch(label, c.case_id);
    const issue = replay_issue(c, label);
    const started = Date.now();
    const deadline = started + args.timeout_min * 60_000;

    if (args.dry_run) {
        let exists = '';
        try {
            if (branch_exists(branch)) exists = ' (it exists: a real run skips this case)';
        } catch {
            exists = " (can't tell whether it exists)";
        }
        console.log(c.case_id);
        console.log(`  branch    ${branch} in ${SANDBOX_REPO}${exists}`);
        console.log(
            `  tree      ${c.repo} at ${c.base_sha} as one fresh commit (no history), without its ` +
                '.github/workflows/ and .env* files, with the sandbox\'s workflows above'
        );
        console.log(`  issue     "${issue.title}" in ${SANDBOX_REPO} (${issue.body.length} characters, ending \`${replay_marker(label, c.case_id)}\`)`);
        console.log(`  dispatch  implement.yml on ${branch} with issue=<the new issue>`);
        console.log(`  wait      for implement, then the review of its PR, up to ${args.timeout_min} min`);
        console.log('');
        return { case_id: c.case_id, skipped: null };
    }

    if (branch_exists(branch))
        return { case_id: c.case_id, skipped: `${branch} exists (replayed before: use a new --label)` };
    push_tree(c, branch);
    const url = gh(['issue', 'create', '-R', SANDBOX_REPO, '--title', issue.title, '--body-file', '-'], issue.body);
    const number = Number(url.split('/').pop());
    if (!Number.isInteger(number)) throw new Error(`no issue number in ${url}`);
    gh(['workflow', 'run', 'implement.yml', '-R', SANDBOX_REPO, '--ref', branch, '-f', `issue=${number}`]);

    const implement = await wait_for(() => {
        const done = runs_on('implement.yml', branch).find((/** @type {any} */ r) => r.status === 'completed');
        return done ?? null;
    }, deadline);
    const minutes = () => (Date.now() - started) / 60_000;
    if (!implement) return { case_id: c.case_id, issue: number, implement: 'timed out', minutes: minutes() };

    const prs = gh_json([
        'pr', 'list', '-R', SANDBOX_REPO, '--state', 'all', '--json', 'number,body,headRefName', '--limit', '50'
    ]);
    const pr = pr_for_issue(prs, number);
    if (!pr) return { case_id: c.case_id, issue: number, implement: implement.conclusion, minutes: minutes() };

    const reviewed = await wait_for(() => {
        const list = runs_on('review.yml', pr.headRefName);
        return list.length && list.every((/** @type {any} */ r) => r.status === 'completed') ? list : null;
    }, deadline);
    const labels = gh_json(['pr', 'view', String(pr.number), '-R', SANDBOX_REPO, '--json', 'labels']).labels;
    return {
        case_id: c.case_id,
        issue: number,
        implement: implement.conclusion,
        pr: pr.number,
        review: reviewed ? (review_verdict(labels) ?? reviewed[0].conclusion) : 'timed out',
        minutes: minutes()
    };
}

let failed = 0;
for (const row of rows) {
    const c = read_case(row);
    /** @type {Parameters<typeof case_line>[0]} */
    let result;
    if ('error' in c) result = { case_id: c.case_id, error: c.error };
    else {
        try {
            result = await replay(c);
        } catch (e) {
            result = { case_id: c.case_id, error: error_text(e) };
        }
    }
    if (result.error) failed++;
    if (!args.dry_run || result.error) console.log(case_line(result));
}
if (failed) process.exitCode = 1;
