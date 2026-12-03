// The collector: reads each project's agent runs from GitHub (lib/projects.mjs) and writes
// `runs`, `spans` and `work_items` to InvokeDB. Idempotent per project: a workflow run already
// in `runs` is skipped, and a work item (keyed by project and PR) is only updated when something
// changed. Used by scripts/collect.mjs and the hourly Collect workflow. The Work page's boards
// aren't collected: the app reads them live (#52, lib/boards-fetch.mjs).

import { parse_db_date, same_minute } from './dates.mjs';
import { map_limit } from './github.mjs';
import { build_run, build_spans, claude_step, parse_job_log } from './parse.mjs';
import { active_projects, is_replay_project } from './projects.mjs';
import { case_totals, checks_passed, parse_marker, replay_fields } from './replay.mjs';
import {
    counts_file,
    find_escape,
    fix_candidates,
    is_decidable,
    is_decided,
    REDECIDE_PER_RUN,
    redecided_fields,
    stale_decisions
} from './escapes.mjs';
import { build_work_item, is_final } from './signal.mjs';
import { TABLE } from './schema.mjs';

// After the first backfill, only workflow runs this close to the newest one collected are
// looked at again (runs still in progress then, or finished late)
const OVERLAP_MS = 2 * 24 * 3600 * 1000;
const PARALLEL = 6;
const WRITE_BATCH = 20; // workflow runs written together

const DATE_FIELDS = [
    'labelled_at',
    'pr_opened_at',
    'first_ci_at',
    'first_verdict_at',
    'merged_at',
    'deployed_at',
    'e2e_at'
];

const PRS_QUERY = `
query($owner: String!, $name: String!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequests(first: 50, after: $cursor, orderBy: { field: CREATED_AT, direction: DESC }) {
      pageInfo { hasNextPage endCursor }
      nodes {
        number title body state createdAt mergedAt additions deletions headRefName
        author { login }
        labels(first: 20) { nodes { name } }
        timelineItems(itemTypes: [LABELED_EVENT], first: 50) {
          nodes { ... on LabeledEvent { createdAt label { name } } }
        }
        closingIssuesReferences(first: 3) {
          nodes {
            number
            body
            labels(first: 20) { nodes { name } }
            timelineItems(itemTypes: [LABELED_EVENT, REOPENED_EVENT], first: 50) {
              nodes {
                __typename
                ... on LabeledEvent { createdAt label { name } }
                ... on ReopenedEvent { createdAt }
              }
            }
          }
        }
      }
    }
  }
}`;

/**
 * Collects every active project in the `projects` table (or only `only`, by slug). A project
 * that fails (#147: GitHub won't read its repo, say) is reported with `warn` and skipped, so
 * the others are still collected; `all_failed` is true only when every project failed.
 * @param {object} o
 * @param {import('./github.mjs').GitHub} o.gh
 * @param {import('./invokedb.mjs').InvokeDB} o.db
 * @param {string} [o.only] one project's slug
 * @param {boolean} [o.dry_run] read everything, write nothing
 * @param {number} [o.limit] at most this many new workflow runs per project (for trying it out)
 * @param {(msg: string) => void} [o.log]
 * @param {(msg: string) => void} [o.warn] a project's failure (`::warning::` in Actions)
 * @param {typeof collect} [o.collect_project] collects one project (tests pass a fake)
 */
export async function collect_all({
    gh,
    db,
    only,
    dry_run = false,
    limit = Infinity,
    log = console.log,
    warn = default_warn,
    collect_project = collect
}) {
    const rows = await db.query_all(TABLE.projects);
    let projects = active_projects(rows, msg => log(`skipped: ${msg}`));
    if (only) projects = projects.filter(p => p.project === only);
    if (!projects.length) {
        log(only ? `No active project ${only}` : 'No active projects (scripts/projects.mjs add)');
        return {};
    }
    const summary = {};
    const failed = [];
    for (const project of projects) {
        log(`\n== ${project.project} (${project.repo})`);
        try {
            summary[project.project] = await collect_project({ gh, db, project, dry_run, limit, log });
        } catch (err) {
            const message = project_error(project, err);
            warn(message);
            summary[project.project] = { error: message };
            failed.push(project.project);
        }
    }
    return {
        ...summary,
        ...(failed.length ? { failed } : {}),
        all_failed: failed.length === projects.length,
        github_calls: gh.calls,
        invokedb_calls: db.calls
    };
}

/**
 * Whether an error is GitHub saying the repo isn't there or the token can't see it. Only
 * `lib/github.mjs`'s own error shapes count (a GraphQL NOT_FOUND, a REST `GET /repos/…` or a
 * job log's 403/404), so an InvokeDB `HTTP 403` isn't blamed on the GitHub token.
 * @param {unknown} err
 */
export function is_no_access(err) {
    const msg = String(/** @type {any} */ (err)?.message ?? err);
    return (
        /^GraphQL: .*(NOT_FOUND|Could not resolve to a Repository)/s.test(msg) ||
        /^GET \/repos\/\S+: HTTP (403|404)\b/.test(msg) ||
        /^log of job \d+: HTTP (403|404)\b/.test(msg)
    );
}

/**
 * The line reported for a project that failed: plainly that the token can't read its repo
 * when GitHub said NOT_FOUND or refused, else the error's own message.
 * @param {{ project: string, repo: string }} project
 * @param {unknown} err
 */
export function project_error(project, err) {
    const head = `${project.project} (${project.repo}) skipped`;
    if (is_no_access(err)) {
        return (
            `${head}: the GitHub token can't read ${project.repo}. Set the repo secret ` +
            'COLLECT_GITHUB_TOKEN (see .github/workflows/collect.yml) to a token that can, ' +
            'or set the project inactive.'
        );
    }
    const msg = String(/** @type {any} */ (err)?.message ?? err);
    return `${head}: ${msg.replace(/\s+/g, ' ').slice(0, 500)}`;
}

/**
 * `::warning::` in GitHub Actions (an annotation on the run), else stderr.
 * @param {string} msg
 */
function default_warn(msg) {
    if (process.env.GITHUB_ACTIONS) console.log(`::warning title=Collect::${msg}`);
    else console.warn(`warning: ${msg}`);
}

/**
 * Collects one project.
 * @param {object} o
 * @param {import('./github.mjs').GitHub} o.gh
 * @param {import('./invokedb.mjs').InvokeDB} o.db
 * @param {ReturnType<typeof import('./projects.mjs').project_settings>} o.project
 * @param {boolean} [o.dry_run]
 * @param {number} [o.limit]
 * @param {(msg: string) => void} [o.log]
 */
export async function collect({ gh, db, project, dry_run = false, limit = Infinity, log = console.log }) {
    const repo = project.repo;
    const label = project.agent_pr_label;
    const prs = await fetch_prs(gh, repo);
    const links = link_maps(prs, label);
    log(`${prs.length} PRs, ${prs.filter(pr => is_agent_pr(pr, label)).length} of them agent PRs`);

    // The replay project (#106): each sandbox issue's `replay:<label>:<case>` marker
    const replay = is_replay_project(project);
    const markers = replay ? await fetch_markers(gh, repo) : null;
    if (markers) log(`${markers.size} replayed cases' issues`);

    const existing = await db.query_all(TABLE.runs, {
        filters: [{ column: 'project', op: 'eq', value: project.project }],
        fields: ['run_id', 'agent', 'pr', 'issue', 'cost_usd', 'started_at', 'num_turns', 'duration_ms']
    });
    const seen = new Set(existing.map(r => String(r.run_id).split('-')[0]));
    const newest = Math.max(0, ...existing.map(r => parse_db_date(r.started_at) || 0));
    const cutoff = newest ? newest - OVERLAP_MS : null;
    log(
        `${existing.length} runs stored` +
            (cutoff ? `; looking at runs since ${new Date(cutoff).toISOString()}` : '; backfill')
    );

    // Workflow runs not collected yet
    let todo = [];
    for (const name of project.agent_workflows) {
        const list = await gh
            .list(
                `/repos/${repo}/actions/workflows/${name}.yml/runs?status=completed`,
                'workflow_runs',
                r => cutoff !== null && Date.parse(r.created_at) < cutoff
            )
            .catch(e => (/HTTP 404/.test(e.message) ? [] : Promise.reject(e)));
        const fresh = list.filter(r => r.conclusion !== 'skipped' && !seen.has(String(r.id)));
        log(`${name}: ${list.length} runs listed, ${fresh.length} new`);
        todo.push(...fresh.map(run => ({ run, workflow_path: run.path || name })));
    }
    todo.sort((a, b) => Date.parse(a.run.created_at) - Date.parse(b.run.created_at));
    if (todo.length > limit) todo = todo.slice(0, limit);

    // Their agent jobs, with logs
    const collected = await map_limit(todo, PARALLEL, async ({ run, workflow_path }) => {
        const { jobs } = await gh.json(`/repos/${repo}/actions/runs/${run.id}/jobs?per_page=100`);
        const out = [];
        for (const job of jobs) {
            if (!claude_step(job)) continue;
            const text = await gh.job_log(repo, job.id);
            const parsed = parse_job_log(text);
            const row = build_run({ project: project.project, workflow_path, run, job, parsed, links });
            out.push({
                run: markers ? { ...row, ...replay_fields(row, markers, links.issue_by_pr) } : row,
                spans: build_spans({ run, job, parsed })
            });
        }
        return out;
    });
    const new_runs = collected.flat();
    log(`${new_runs.length} new agent runs from ${todo.length} workflow runs`);

    if (!dry_run) {
        for (let i = 0; i < new_runs.length; i += WRITE_BATCH) {
            await write_runs(db, new_runs.slice(i, i + WRITE_BATCH));
        }
    }

    const all_runs = [...existing, ...new_runs.map(r => r.run)];
    const items = label
        ? await collect_work_items({ gh, db, project, prs, runs: all_runs, markers, dry_run, log })
        : { work_items_added: 0, work_items_updated: 0 };
    if (!label) log('work items: off (no agent_pr_label)');

    return {
        new_runs: new_runs.length,
        new_spans: new_runs.reduce((n, r) => n + r.spans.length, 0),
        ...items
    };
}

// Spans first, then their runs: a run row means its spans are complete. Spans left by an
// earlier, interrupted write are deleted first.
async function write_runs(db, batch) {
    const run_ids = batch.map(r => r.run.run_id);
    const stale = await db.query_all(TABLE.spans, {
        filters: [{ column: 'run_id', op: 'in', value: run_ids }],
        fields: ['run_id']
    });
    if (stale.length) await db.delete(TABLE.spans, stale.map(s => s._id));
    await db.insert(
        TABLE.spans,
        batch.flatMap(r => r.spans)
    );
    await db.insert(
        TABLE.runs,
        batch.map(r => r.run)
    );
}

async function collect_work_items({ gh, db, project, prs, runs, markers = null, dry_run, log }) {
    const repo = project.repo;
    const stored = await db.query_all(TABLE.work_items, {
        filters: [{ column: 'project', op: 'eq', value: project.project }]
    });
    const by_pr = new Map(stored.map(w => [Number(w.pr), w]));
    // The stored rows whose escape isn't decided yet, asked of InvokeDB itself (#137)
    const undecided = markers ? new Set() : await undecided_prs(db, project.project, stored, log);
    // and some decided under an older rule, to decide again (#167)
    const decided_rows = stored.filter(r => !undecided.has(Number(r.pr)));
    const redecide = new Set(markers ? [] : stale_decisions(decided_rows, REDECIDE_PER_RUN));
    const to_decide = new Set([...undecided, ...redecide]);
    // A replayed case's PR never deploys and has no escapes: merged or closed, it's done
    const final = markers
        ? row => row.outcome === 'merged' || row.outcome === 'closed'
        : row => is_final(to_decide.has(Number(row.pr)) ? { ...row, escaped: null } : row);
    const agent_prs = prs
        .filter(pr => is_agent_pr(pr, project.agent_pr_label))
        .filter(pr => {
            const row = by_pr.get(pr.number);
            return !row || !final(row);
        });
    if (!agent_prs.length) {
        log('work items: nothing open');
        return { work_items_added: 0, work_items_updated: 0 };
    }

    // A project without a deploy or E2E workflow simply gets no such timestamps
    const runs_of = (name, query = 'status=completed') =>
        name
            ? gh
                  .list(`/repos/${repo}/actions/workflows/${name}.yml/runs?${query}`, 'workflow_runs')
                  .catch(e => (/HTTP 404/.test(e.message) ? [] : Promise.reject(e)))
            : Promise.resolve([]);
    const cd_runs = await runs_of(project.deploy_workflow);
    const e2e_runs = await runs_of(project.e2e_workflow);

    // A PR's changed files with their patches, read once per run of the collector (a fix can
    // follow several PRs)
    const file_lists = new Map();
    const files_of_pr = number => {
        if (!file_lists.has(number)) {
            file_lists.set(
                number,
                gh.list(`/repos/${repo}/pulls/${number}/files`, null).then(files =>
                    files.map(f => ({
                        filename: f.filename,
                        previous_filename: f.previous_filename ?? null,
                        patch: f.patch ?? null
                    }))
                )
            );
        }
        return file_lists.get(number);
    };
    const now = Date.now();
    const escapes = new Map(); // PR → its escape fields decided this run ({} when not)

    const items = await map_limit(agent_prs, PARALLEL, async pr => {
        const ci_runs = await runs_of(
            project.ci_workflow,
            `branch=${encodeURIComponent(pr.head)}`
        );
        const item = build_work_item({ pr, ci_runs, cd_runs, e2e_runs, runs });
        if (markers) {
            // A replayed case (#106): no escapes; its label and case, checks and run totals
            return {
                ...item,
                ...replay_fields(item, markers),
                checks: checks_passed(ci_runs, pr.created_at),
                ...case_totals(runs.filter(r => Number(r.pr) === pr.number)),
                project: project.project
            };
        }
        const row = by_pr.get(pr.number);
        const decided = Boolean(row) && !to_decide.has(pr.number);
        const found = await escape_of({ pr, decided, repo, prs, runs, now, files_of_pr });
        // Decided again: every field written, so nothing of the old decision is left
        const escape =
            redecide.has(pr.number) && found.escaped !== undefined ? redecided_fields(found) : found;
        escapes.set(pr.number, escape);
        return {
            ...item,
            ...escape,
            project: project.project
        };
    });

    const added = [];
    const updated = [];
    for (const item of items) {
        const row = by_pr.get(item.pr);
        if (!row) {
            added.push(item);
            continue;
        }
        const changes = work_item_changes(row, item, escapes.get(item.pr), to_decide.has(item.pr));
        if (Object.keys(changes).length) updated.push({ _id: row._id, ...changes });
    }
    log(`work items: ${added.length} new, ${updated.length} changed, ${items.length} looked at`);
    if (!markers) {
        const now_decided = [...escapes.values()].filter(e => e.escaped !== undefined);
        log(
            `escapes: ${now_decided.length} decided (${now_decided.filter(e => e.escaped === 1).length} escaped), ` +
                `${undecided.size} stored undecided before this run` +
                (redecide.size ? `, ${redecide.size} decided under an older rule taken again` : '')
        );
    }
    if (!dry_run) {
        await db.insert(TABLE.work_items, added);
        await db.update(TABLE.work_items, updated);
    }
    return { work_items_added: added.length, work_items_updated: updated.length };
}

/**
 * The PRs of the project's stored work items whose `escaped` is still empty (#137). InvokeDB
 * is asked with the `empty` filter, so the answer doesn't hang on how its API reads an empty
 * number cell back; a row whose cell reads back empty counts too. If InvokeDB refuses the
 * filter, only the cells read back are used, and the log says so.
 * @param {{ query_all: Function }} db
 * @param {string} project
 * @param {Array<Record<string, any>>} stored the project's `work_items` rows
 * @param {(msg: string) => void} log
 * @returns {Promise<Set<number>>}
 */
export async function undecided_prs(db, project, stored, log) {
    const out = new Set(stored.filter(r => !is_decided(r.escaped)).map(r => Number(r.pr)));
    try {
        const rows = await db.query_all(TABLE.work_items, {
            filters: [
                { column: 'project', op: 'eq', value: project },
                { column: 'escaped', op: 'empty', value: true }
            ],
            fields: ['pr']
        });
        for (const r of rows) out.add(Number(r.pr));
    } catch (e) {
        const msg = String(/** @type {any} */ (e)?.message ?? e).slice(0, 200);
        log(`escapes: InvokeDB refused the empty-escaped filter (${msg}); using the cells read back`);
    }
    return out;
}

/**
 * What to update on a stored work item: the fields that changed and, while the stored row's
 * escape is undecided, every escape field decided this run, even one that reads back the same
 * (#137: an empty cell must not hide a decided `escaped: 0`).
 * @param {Record<string, any>} row the stored row
 * @param {Record<string, any>} item the work item built now
 * @param {Record<string, any>} [escape] `escape_fields` of this run ({} when not decided)
 * @param {boolean} [undecided] whether InvokeDB holds no escape for the row
 */
export function work_item_changes(row, item, escape = {}, undecided = false) {
    const changes = changed_fields(row, item);
    return undecided ? { ...changes, ...escape } : changes;
}

// The escape fields of a merged PR (lib/escapes.mjs), read from GitHub only once 7 days have
// passed since its merge and only while the stored row hasn't decided it under the current
// rule (`decided`); {} otherwise (null fields are never written, so a decided row keeps its
// answer).
async function escape_of({ pr, decided, repo, prs, runs, now, files_of_pr }) {
    if (!pr.merged_at || !is_decidable(pr.merged_at, now)) return {};
    if (decided) return {};
    const files = await files_of_pr(pr.number);
    const files_of = new Map();
    if (files.some(f => counts_file(f.filename))) {
        for (const c of fix_candidates(pr, prs, runs)) {
            files_of.set(c.number, await files_of_pr(c.number));
        }
    }
    return escape_fields(find_escape({ pr, files, prs, files_of, runs, repo, now }));
}

/** `find_escape`'s answer without its null fields, as merged into a work item. */
export function escape_fields(escape) {
    return Object.fromEntries(Object.entries(escape).filter(([, v]) => v !== null));
}

/**
 * The fields of `item` that differ from the stored `row` (dates to the minute: lib/dates.mjs).
 * An empty stored cell differs from any number, 0 included (#137: `Number(null)` is 0, so a
 * decided `escaped: 0` looked unchanged and was never written).
 */
export function changed_fields(row, item) {
    const out = {};
    for (const [key, value] of Object.entries(item)) {
        if (value === null || value === undefined) continue;
        const before = row[key];
        const same = DATE_FIELDS.includes(key)
            ? same_minute(before, value)
            : typeof value === 'number'
              ? is_decided(before) && Number(before) === value
              : before === value;
        if (!same) out[key] = value;
    }
    return out;
}

/** Whether a PR carries (or once carried) the project's agent PR label. */
export function is_agent_pr(pr, label) {
    if (!label) return false;
    return pr.labels.includes(label) || pr.label_events.some(e => e.name === label);
}

/** Branch → PR, issue → PR and PR → issue, for runs that name only one of them. */
export function link_maps(prs, label = null) {
    const pr_by_branch = new Map();
    const pr_by_issue = new Map();
    const issue_by_pr = new Map();
    // Oldest first, so a later PR from the same branch or for the same issue wins
    for (const pr of [...prs].sort((a, b) => a.number - b.number)) {
        pr_by_branch.set(pr.head, pr.number);
        const issue = pr.issue?.number ?? branch_issue(pr.head);
        if (issue) {
            issue_by_pr.set(pr.number, issue);
            if (is_agent_pr(pr, label) || !pr_by_issue.has(issue)) {
                pr_by_issue.set(issue, pr.number);
            }
        }
    }
    return { pr_by_branch, pr_by_issue, issue_by_pr };
}

/** 333 from the branch '333-demo-workspace'. */
export function branch_issue(branch) {
    const m = /^(\d+)-/.exec(branch || '');
    return m ? Number(m[1]) : null;
}

/** Issue number → its `replay:<label>:<case>` marker, for every issue of the sandbox that has one. */
async function fetch_markers(gh, repo) {
    const issues = await gh.list(`/repos/${repo}/issues?state=all`, null);
    return markers_of(issues);
}

/** The markers of GitHub's issues list (its PRs left out), by issue number. */
export function markers_of(issues) {
    const out = new Map();
    for (const issue of issues) {
        if (issue.pull_request) continue;
        const m = parse_marker(issue.body);
        if (m) out.set(Number(issue.number), m);
    }
    return out;
}

async function fetch_prs(gh, repo) {
    const [owner, name] = repo.split('/');
    const prs = [];
    let cursor = null;
    do {
        const data = await gh.graphql(PRS_QUERY, { owner, name, cursor });
        const page = data.repository.pullRequests;
        prs.push(...page.nodes.map(normalize_pr));
        cursor = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
    } while (cursor);
    return prs;
}

const label_names = node => node.labels.nodes.map(l => l.name);
const label_events = node =>
    node.timelineItems.nodes
        .filter(e => e.label)
        .map(e => ({ name: e.label.name, at: e.createdAt }));

function normalize_pr(node) {
    const issues = node.closingIssuesReferences.nodes;
    const issue = issues[0];
    return {
        number: node.number,
        title: node.title,
        author: node.author?.login ?? null,
        state: node.state,
        created_at: node.createdAt,
        merged_at: node.mergedAt,
        additions: node.additions,
        deletions: node.deletions,
        head: node.headRefName,
        labels: label_names(node),
        label_events: label_events(node),
        // Every closing issue's labels, for the escape rules (a follow-up closing a `bug`)
        closing_labels: [...new Set(issues.flatMap(label_names))],
        // and whether a follow-up names an agent PR (#167)
        body: node.body ?? '',
        closing_bodies: issues.map(i => i.body ?? '').filter(Boolean),
        issue: issue
            ? {
                  number: issue.number,
                  labels: label_names(issue),
                  label_events: label_events(issue),
                  reopened_at: issue.timelineItems.nodes
                      .filter(e => e.__typename === 'ReopenedEvent')
                      .map(e => e.createdAt)
              }
            : null
    };
}
