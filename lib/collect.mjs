// The collector: reads each project's agent runs from GitHub (lib/projects.mjs) and writes
// `runs`, `spans` and `work_items` to InvokeDB. Idempotent per project: a workflow run already
// in `runs` is skipped, and a work item (keyed by project and PR) is only updated when something
// changed. Used by scripts/collect.mjs and, later, the scheduled Action. Then the owner's
// Project boards into `board_items`, for the Work page (#30, lib/boards.mjs).

import { board_item_row, can_replace, diff_rows, needs_owner_pr_row } from './boards.mjs';
import { parse_db_date, same_minute } from './dates.mjs';
import { map_limit } from './github.mjs';
import { build_run, build_spans, claude_step, parse_job_log } from './parse.mjs';
import { active_projects } from './projects.mjs';
import {
    counts_file,
    find_escape,
    fix_candidates,
    is_decidable,
    is_decided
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
        number title state createdAt mergedAt additions deletions headRefName
        author { login }
        labels(first: 20) { nodes { name } }
        timelineItems(itemTypes: [LABELED_EVENT], first: 50) {
          nodes { ... on LabeledEvent { createdAt label { name } } }
        }
        closingIssuesReferences(first: 3) {
          nodes {
            number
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
 * Collects every active project in the `projects` table (or only `only`, by slug).
 * @param {object} o
 * @param {import('./github.mjs').GitHub} o.gh
 * @param {import('./github.mjs').GitHub} [o.boards_gh] for the boards (needs read:project)
 * @param {import('./invokedb.mjs').InvokeDB} o.db
 * @param {string} [o.only] one project's slug
 * @param {boolean} [o.dry_run] read everything, write nothing
 * @param {number} [o.limit] at most this many new workflow runs per project (for trying it out)
 * @param {(msg: string) => void} [o.log]
 */
export async function collect_all({
    gh,
    boards_gh = gh,
    db,
    only,
    dry_run = false,
    limit = Infinity,
    log = console.log
}) {
    const rows = await db.query_all(TABLE.projects);
    let projects = active_projects(rows, msg => log(`skipped: ${msg}`));
    if (only) projects = projects.filter(p => p.project === only);
    if (!projects.length) {
        log(only ? `No active project ${only}` : 'No active projects (scripts/projects.mjs add)');
        return {};
    }
    const summary = {};
    for (const project of projects) {
        log(`\n== ${project.project} (${project.repo})`);
        summary[project.project] = await collect({ gh, db, project, dry_run, limit, log });
    }
    // The boards belong to the owners, not to one project: only on a full collect. A token
    // that can't read them (the Actions workflow token) skips them, never the rest
    if (!only) {
        log('\n== boards');
        const owners = [...new Set(projects.map(p => p.repo.split('/')[0]))];
        try {
            summary.boards = await collect_boards({ gh: boards_gh, db, owners, dry_run, log });
        } catch (e) {
            log(`boards: skipped (${e.message.slice(0, 300)})`);
            summary.boards = 'skipped';
        }
    }
    return { ...summary, github_calls: gh.calls, invokedb_calls: db.calls };
}

const BOARDS_QUERY = `
query($login: String!) {
  repositoryOwner(login: $login) {
    ... on ProjectV2Owner { projectsV2(first: 50) { nodes { number title closed } } }
  }
}`;

const BOARD_ITEMS_QUERY = `
query($login: String!, $number: Int!, $cursor: String) {
  repositoryOwner(login: $login) {
    ... on ProjectV2Owner {
      projectV2(number: $number) {
        items(first: 100, after: $cursor, orderBy: { field: POSITION, direction: ASC }) {
          pageInfo { hasNextPage endCursor }
          nodes {
            id updatedAt
            fieldValueByName(name: "Status") {
              ... on ProjectV2ItemFieldSingleSelectValue { name }
            }
            content {
              __typename
              ... on Issue {
                number title state url closedAt updatedAt
                repository { nameWithOwner }
                labels(first: 20) { nodes { name } }
                assignees(first: 5) { nodes { login } }
                closedByPullRequestsReferences(first: 5, includeClosedPrs: true) {
                  nodes { number state }
                }
              }
              ... on PullRequest {
                number title state url closedAt updatedAt
                repository { nameWithOwner }
                labels(first: 20) { nodes { name } }
                assignees(first: 5) { nodes { login } }
              }
              ... on DraftIssue { title updatedAt }
            }
          }
        }
      }
    }
  }
}`;

const NEEDS_OWNER_QUERY = `
query($q: String!) {
  search(type: ISSUE, query: $q, first: 100) {
    nodes {
      ... on PullRequest {
        number title url updatedAt
        repository { nameWithOwner }
        labels(first: 20) { nodes { name } }
      }
    }
  }
}`;

/**
 * Every open board of `owners` (in board order) and their open PRs labelled needs-owner or hold, into
 * `board_items`: new items inserted, changed ones updated, removed ones deleted (lib/boards.mjs).
 * Throws when the token can't read boards (it needs `read:project`).
 */
export async function collect_boards({ gh, db, owners, dry_run = false, log = console.log }) {
    const fresh = [];
    for (const login of owners) {
        const data = await gh.graphql(BOARDS_QUERY, { login });
        const boards = (data.repositoryOwner?.projectsV2?.nodes || []).filter(b => b && !b.closed);
        if (!data.repositoryOwner?.projectsV2) {
            throw new Error(`can't read ${login}'s boards (the token needs read:project)`);
        }
        for (const board of boards) {
            let cursor = null;
            let position = 0;
            const before = fresh.length;
            do {
                const page = await gh.graphql(BOARD_ITEMS_QUERY, {
                    login,
                    number: board.number,
                    cursor
                });
                const items = page.repositoryOwner.projectV2.items;
                for (const node of items.nodes) {
                    if (node) fresh.push(board_item_row(board, node, position++));
                }
                cursor = items.pageInfo.hasNextPage ? items.pageInfo.endCursor : null;
            } while (cursor);
            log(`${login} board ${board.number} (${board.title}): ${fresh.length - before} items`);
        }
        // a comma in label: is GitHub search's OR (#65: held PRs wait on the owner too)
        const q = `is:pr is:open label:needs-owner,hold user:${login} archived:false`;
        const prs = (await gh.graphql(NEEDS_OWNER_QUERY, { q })).search.nodes.filter(
            n => n?.number
        );
        fresh.push(...prs.map(needs_owner_pr_row));
        log(`${login}: ${prs.length} open PRs labelled needs-owner or hold`);
    }

    const stored = await db.query_all(TABLE.board_items);
    if (!can_replace(stored, fresh)) {
        throw new Error(
            `read no board items while ${stored.length} are stored: the token can't see the boards (it needs read:project); keeping them`
        );
    }
    const { insert, update, remove } = diff_rows(stored, fresh);
    log(`board items: ${insert.length} new, ${update.length} changed, ${remove.length} removed`);
    if (!dry_run) {
        await db.insert(TABLE.board_items, insert);
        await db.update(TABLE.board_items, update);
        await db.delete(TABLE.board_items, remove);
    }
    return {
        board_items_added: insert.length,
        board_items_updated: update.length,
        board_items_removed: remove.length
    };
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

    const existing = await db.query_all(TABLE.runs, {
        filters: [{ column: 'project', op: 'eq', value: project.project }],
        fields: ['run_id', 'agent', 'pr', 'issue', 'cost_usd', 'started_at']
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
            out.push({
                run: build_run({ project: project.project, workflow_path, run, job, parsed, links }),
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
        ? await collect_work_items({ gh, db, project, prs, runs: all_runs, dry_run, log })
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

async function collect_work_items({ gh, db, project, prs, runs, dry_run, log }) {
    const repo = project.repo;
    const stored = await db.query_all(TABLE.work_items, {
        filters: [{ column: 'project', op: 'eq', value: project.project }]
    });
    const by_pr = new Map(stored.map(w => [Number(w.pr), w]));
    const agent_prs = prs
        .filter(pr => is_agent_pr(pr, project.agent_pr_label))
        .filter(pr => {
            const row = by_pr.get(pr.number);
            return !row || !is_final(row);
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

    // A PR's changed files, read once per run of the collector (a fix can follow several PRs)
    const file_lists = new Map();
    const files_of_pr = number => {
        if (!file_lists.has(number)) {
            file_lists.set(
                number,
                gh
                    .list(`/repos/${repo}/pulls/${number}/files`, null)
                    .then(files =>
                        files.flatMap(f => [f.filename, f.previous_filename].filter(Boolean))
                    )
            );
        }
        return file_lists.get(number);
    };
    const now = Date.now();

    const items = await map_limit(agent_prs, PARALLEL, async pr => {
        const ci_runs = await runs_of(
            project.ci_workflow,
            `branch=${encodeURIComponent(pr.head)}`
        );
        const escape = await escape_of({ pr, row: by_pr.get(pr.number), prs, runs, now, files_of_pr });
        return {
            ...build_work_item({ pr, ci_runs, cd_runs, e2e_runs, runs }),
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
        const changes = changed_fields(row, item);
        if (Object.keys(changes).length) updated.push({ _id: row._id, ...changes });
    }
    log(`work items: ${added.length} new, ${updated.length} changed, ${items.length} looked at`);
    if (!dry_run) {
        await db.insert(TABLE.work_items, added);
        await db.update(TABLE.work_items, updated);
    }
    return { work_items_added: added.length, work_items_updated: updated.length };
}

// The escape fields of a merged PR (lib/escapes.mjs), read from GitHub only once 7 days have
// passed since its merge and only while the stored row hasn't decided it; {} otherwise (null
// fields are never written, so a decided row keeps its answer).
async function escape_of({ pr, row, prs, runs, now, files_of_pr }) {
    if (!pr.merged_at || !is_decidable(pr.merged_at, now)) return {};
    if (row && is_decided(row.escaped)) return {};
    const files = await files_of_pr(pr.number);
    const files_of = new Map();
    if (files.some(counts_file)) {
        for (const c of fix_candidates(pr, prs, runs)) {
            files_of.set(c.number, await files_of_pr(c.number));
        }
    }
    const escape = find_escape({ pr, files, prs, files_of, runs, now });
    return Object.fromEntries(Object.entries(escape).filter(([, v]) => v !== null));
}

/** The fields of `item` that differ from the stored `row` (dates to the minute: lib/dates.mjs). */
export function changed_fields(row, item) {
    const out = {};
    for (const [key, value] of Object.entries(item)) {
        if (value === null || value === undefined) continue;
        const before = row[key];
        const same = DATE_FIELDS.includes(key)
            ? same_minute(before, value)
            : typeof value === 'number'
              ? Number(before) === value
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
