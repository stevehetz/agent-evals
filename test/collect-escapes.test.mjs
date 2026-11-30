// #137: a stored, undecided work item gets its escape decided and written by `collect`, end to
// end, from the shapes the real clients give: GitHub's GraphQL PRs and InvokeDB's rows (dates
// in ISO 8601 with milliseconds since invokedb#365, an empty number cell read back as null or,
// in case the API reads it as a number, as 0).

import assert from 'node:assert/strict';
import test from 'node:test';
import { collect, undecided_prs, work_item_changes } from '../lib/collect.mjs';

const DAY = 24 * 3600 * 1000;
const MERGED = '2026-11-10T12:00:00Z'; // far more than 7 days before the test runs
const PROJECT = {
    project: 'invokedb',
    repo: 'stevehetzl/invokedb',
    agent_pr_label: 'agent-pr',
    agent_workflows: [],
    ci_workflow: 'ci',
    deploy_workflow: null,
    e2e_workflow: null
};

/** A PR as GitHub's GraphQL answers PRS_QUERY. */
function pr_node(number, { merged_at = MERGED, head = `${number}-change`, labels = ['agent-pr'], closing = [] } = {}) {
    return {
        number,
        title: `Change ${number}`,
        state: merged_at ? 'MERGED' : 'OPEN',
        createdAt: '2026-11-09T10:00:00Z',
        mergedAt: merged_at,
        additions: 3,
        deletions: 1,
        headRefName: head,
        author: { login: 'claude' },
        labels: { nodes: labels.map(name => ({ name })) },
        timelineItems: { nodes: [] },
        closingIssuesReferences: {
            nodes: closing.map(c => ({
                number: c.number,
                labels: { nodes: c.labels.map(name => ({ name })) },
                timelineItems: { nodes: [] }
            }))
        }
    };
}

/** A fake GitHub: the PRs above, each PR's changed files, no workflow runs. */
function fake_github(nodes, files = {}) {
    const calls = [];
    return {
        calls,
        graphql: async () => ({
            repository: { pullRequests: { pageInfo: { hasNextPage: false, endCursor: null }, nodes } }
        }),
        list: async path => {
            calls.push(path);
            const m = /\/pulls\/(\d+)\/files/.exec(path);
            return m ? (files[m[1]] || []).map(filename => ({ filename })) : [];
        },
        json: async () => ({ jobs: [] }),
        job_log: async () => null
    };
}

/**
 * A stored `work_items` row of a merged PR, as InvokeDB's query answers it: every column, the
 * dates in ISO 8601 with milliseconds, an undecided escape empty.
 */
function stored_row(pr, escaped = null) {
    return {
        _id: `w${pr}`,
        project: 'invokedb',
        issue: null,
        pr,
        labelled_at: null,
        pr_opened_at: '2026-11-09T10:00:00.000Z',
        first_ci_at: null,
        first_verdict_at: null,
        merged_at: '2026-11-10T12:00:00.000Z',
        deployed_at: null,
        e2e_at: null,
        review_rounds: 0,
        repairs: 0,
        outcome: 'merged',
        cost_usd: 0,
        lines_changed: 4,
        escaped,
        escaped_by: null,
        escape_kind: null,
        escape_files: null
    };
}

/**
 * A fake InvokeDB holding `work_items`: `eq` and `empty` filters, `fields`, and the writes.
 * `read` turns a stored row into what the API answers (to try an empty cell read as 0).
 */
function fake_db(work_items, { read = r => r, empty_filter = true } = {}) {
    const updates = [];
    const inserts = [];
    const matches = (row, f) => {
        if (f.op === 'eq') return row[f.column] === f.value;
        if (f.op === 'empty') {
            if (!empty_filter) throw new Error('query work_items: HTTP 400 unknown op');
            const v = row[f.column];
            return (v === null || v === undefined || v === '') === Boolean(f.value);
        }
        throw new Error(`op ${f.op}`);
    };
    return {
        updates,
        inserts,
        query_all: async (table, { filters = [], fields } = {}) => {
            const rows = table === 'work_items' ? work_items : [];
            return rows
                .filter(r => filters.every(f => matches(r, f)))
                .map(read)
                .map(r => (fields ? Object.fromEntries(['_id', ...fields].map(k => [k, r[k]])) : r));
        },
        insert: async (_table, rows) => inserts.push(...rows),
        update: async (_table, rows) => updates.push(...rows),
        delete: async () => {}
    };
}

const quiet = () => {};

test('collect: a merged PR past 7 days with no follow-up gets escaped 0 written', async () => {
    const db = fake_db([stored_row(100)]);
    const gh = fake_github([pr_node(100)], { 100: ['src/csv.ts'] });
    const out = await collect({ gh, db, project: PROJECT, log: quiet });
    assert.equal(out.work_items_updated, 1);
    assert.deepEqual(db.updates, [{ _id: 'w100', escaped: 0 }]);
});

test('collect: a merged PR past 7 days with a bug fix after it gets escaped 1 and its evidence', async () => {
    const db = fake_db([stored_row(100)]);
    const fix = pr_node(101, {
        merged_at: '2026-11-12T12:00:00Z',
        head: '120-fix-csv',
        labels: [],
        closing: [{ number: 120, labels: ['bug'] }]
    });
    const gh = fake_github([fix, pr_node(100)], { 100: ['src/csv.ts'], 101: ['src/csv.ts'] });
    await collect({ gh, db, project: PROJECT, log: quiet });
    assert.deepEqual(db.updates, [
        { _id: 'w100', escaped: 1, escaped_by: 101, escape_kind: 'fix', escape_files: 'src/csv.ts' }
    ]);
});

test('collect: an empty escaped read back as 0 is still decided and written (the filter says empty)', async () => {
    const as_zero = r => ({ ...r, escaped: r.escaped ?? 0, escaped_by: r.escaped_by ?? 0 });
    const db = fake_db([stored_row(100)], { read: as_zero });
    const gh = fake_github([pr_node(100)], { 100: ['src/csv.ts'] });
    await collect({ gh, db, project: PROJECT, log: quiet });
    assert.deepEqual(db.updates, [{ _id: 'w100', escaped: 0 }]);
});

test('collect: a decided row is neither read from GitHub again nor rewritten', async () => {
    const db = fake_db([stored_row(100, 0)]);
    const gh = fake_github([pr_node(100)], { 100: ['src/csv.ts'] });
    await collect({ gh, db, project: PROJECT, log: quiet });
    assert.deepEqual(db.updates, []);
    assert.ok(!gh.calls.some(p => p.includes('/files')));
});

test('collect: under 7 days since the merge, nothing about the escape is written', async () => {
    const recent = new Date(Date.now() - 2 * DAY).toISOString();
    const db = fake_db([{ ...stored_row(100), merged_at: recent }]);
    const gh = fake_github([pr_node(100, { merged_at: recent })], { 100: ['src/csv.ts'] });
    await collect({ gh, db, project: PROJECT, log: quiet });
    assert.deepEqual(db.updates, []);
});

test('collect logs how many escapes it decided', async () => {
    const lines = [];
    const db = fake_db([stored_row(100), stored_row(102)]);
    const gh = fake_github([pr_node(102), pr_node(100)], { 100: ['a.ts'], 102: ['b.ts'] });
    await collect({ gh, db, project: PROJECT, log: l => lines.push(l) });
    assert.ok(lines.includes('work items: 0 new, 2 changed, 2 looked at'));
    assert.ok(lines.includes('escapes: 2 decided (0 escaped), 2 stored undecided before this run'));
});

test('undecided_prs: the empty filter and the cells read back, or the cells alone if refused', async () => {
    const rows = [stored_row(1), stored_row(2, 0), stored_row(3, 1)];
    assert.deepEqual([...(await undecided_prs(fake_db(rows), 'invokedb', rows, quiet))], [1]);

    const zero = fake_db(rows, { read: r => ({ ...r, escaped: r.escaped ?? 0 }) });
    const read = await zero.query_all('work_items');
    assert.deepEqual([...(await undecided_prs(zero, 'invokedb', read, quiet))], [1]);

    const lines = [];
    const refused = fake_db(rows, { empty_filter: false });
    assert.deepEqual([...(await undecided_prs(refused, 'invokedb', rows, l => lines.push(l)))], [1]);
    assert.match(lines[0], /refused the empty-escaped filter/);
});

test('work_item_changes: an undecided row takes every decided escape field, a decided one only changes', () => {
    const row = { pr: 5, escaped: 0, escaped_by: 0 };
    const escape = { escaped: 0 };
    assert.deepEqual(work_item_changes(row, { pr: 5, ...escape }, escape, true), { escaped: 0 });
    assert.deepEqual(work_item_changes(row, { pr: 5, ...escape }, escape, false), {});
    assert.deepEqual(work_item_changes(row, { pr: 5 }, {}, true), {});
});
