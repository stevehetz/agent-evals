// #137: a stored, undecided work item gets its escape decided and written by `collect`, end to
// end, from the shapes the real clients give: GitHub's GraphQL PRs and InvokeDB's rows (dates
// in ISO 8601 with milliseconds since invokedb#365, an empty number cell read back as null or,
// in case the API reads it as a number, as 0).

import assert from 'node:assert/strict';
import test from 'node:test';
import { collect, undecided_prs, work_item_changes } from '../lib/collect.mjs';
import { ESCAPE_RULE, REDECIDE_PER_RUN } from '../lib/escapes.mjs';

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
function pr_node(
    number,
    { merged_at = MERGED, head = `${number}-change`, labels = ['agent-pr'], closing = [], body = '' } = {}
) {
    return {
        number,
        title: `Change ${number}`,
        body,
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
                body: c.body ?? null,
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
            return m
                ? (files[m[1]] || []).map(f => (typeof f === 'string' ? { filename: f } : f))
                : [];
        },
        json: async () => ({ jobs: [] }),
        job_log: async () => null
    };
}

/**
 * A stored `work_items` row of a merged PR, as InvokeDB's query answers it: every column, the
 * dates in ISO 8601 with milliseconds, an undecided escape empty.
 */
function stored_row(pr, escaped = null, escape_rule = escaped === null ? null : ESCAPE_RULE) {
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
        escape_files: null,
        escape_note: null,
        escape_rule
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
    assert.deepEqual(db.updates, [{ _id: 'w100', escaped: 0, escape_rule: ESCAPE_RULE }]);
});

const LINE = 'export const to_line = r => r.join(SEPARATOR);';
const csv_patch = sign => ['@@ -1,2 +1,2 @@', " const SEPARATOR = ',';", sign + LINE].join('\n');
const bug_fix_node = (extra = {}) =>
    pr_node(101, {
        merged_at: '2026-11-12T12:00:00Z',
        head: '120-fix-csv',
        labels: [],
        closing: [{ number: 120, labels: ['bug'] }],
        ...extra
    });

test('collect: a bug fix that only shares a file is no escape (#167)', async () => {
    const db = fake_db([stored_row(100)]);
    const gh = fake_github([bug_fix_node(), pr_node(100)], {
        100: [{ filename: 'src/csv.ts', patch: csv_patch('+') }],
        101: [
            {
                filename: 'src/csv.ts',
                patch: ['@@ -9 +9 @@', '-const unrelated_thing = 1;', '+const unrelated_thing = 2;'].join('\n')
            }
        ]
    });
    await collect({ gh, db, project: PROJECT, log: quiet });
    assert.deepEqual(db.updates, [{ _id: 'w100', escaped: 0, escape_rule: ESCAPE_RULE }]);
});

test('collect: a bug fix that rewrites a line the PR added gets escaped 1 and its evidence', async () => {
    const db = fake_db([stored_row(100)]);
    const gh = fake_github([bug_fix_node(), pr_node(100)], {
        100: [{ filename: 'src/csv.ts', patch: csv_patch('+') }],
        101: [{ filename: 'src/csv.ts', patch: csv_patch('-') }]
    });
    await collect({ gh, db, project: PROJECT, log: quiet });
    assert.deepEqual(db.updates, [
        {
            _id: 'w100',
            escaped: 1,
            escaped_by: 101,
            escape_kind: 'fix',
            escape_files: 'src/csv.ts',
            escape_note: '`' + LINE + '`',
            escape_rule: ESCAPE_RULE
        }
    ]);
});

test('collect: a bug fix whose closing issue names the PR by URL gets escaped 1', async () => {
    const db = fake_db([stored_row(100)]);
    const body = `Broken since https://github.com/${PROJECT.repo}/pull/100`;
    const gh = fake_github(
        [bug_fix_node({ closing: [{ number: 120, labels: ['bug'], body }] }), pr_node(100)],
        { 100: ['src/csv.ts'], 101: ['src/other.ts'] }
    );
    await collect({ gh, db, project: PROJECT, log: quiet });
    assert.deepEqual(db.updates, [
        {
            _id: 'w100',
            escaped: 1,
            escaped_by: 101,
            escape_kind: 'fix',
            escape_note: 'named',
            escape_rule: ESCAPE_RULE
        }
    ]);
});

test('collect: an empty escaped read back as 0 is still decided and written (the filter says empty)', async () => {
    const as_zero = r => ({ ...r, escaped: r.escaped ?? 0, escaped_by: r.escaped_by ?? 0 });
    const db = fake_db([stored_row(100)], { read: as_zero });
    const gh = fake_github([pr_node(100)], { 100: ['src/csv.ts'] });
    await collect({ gh, db, project: PROJECT, log: quiet });
    assert.deepEqual(db.updates, [{ _id: 'w100', escaped: 0, escape_rule: ESCAPE_RULE }]);
});

test('collect: a row decided under the current rule is neither read from GitHub again nor rewritten', async () => {
    const db = fake_db([stored_row(100, 0)]);
    const gh = fake_github([pr_node(100)], { 100: ['src/csv.ts'] });
    await collect({ gh, db, project: PROJECT, log: quiet });
    assert.deepEqual(db.updates, []);
    assert.ok(!gh.calls.some(p => p.includes('/files')));
});

test('collect: a row decided under the old rule is decided again, its old evidence cleared', async () => {
    const old = {
        ...stored_row(100, 1, null),
        escaped_by: 101,
        escape_kind: 'fix',
        escape_files: 'src/csv.ts'
    };
    const db = fake_db([old]);
    const gh = fake_github([bug_fix_node(), pr_node(100)], {
        100: ['src/csv.ts'],
        101: ['src/csv.ts']
    });
    const lines = [];
    await collect({ gh, db, project: PROJECT, log: l => lines.push(l) });
    assert.deepEqual(db.updates, [
        {
            _id: 'w100',
            escaped: 0,
            escaped_by: 0,
            escape_kind: '',
            escape_files: '',
            escape_note: '',
            escape_rule: ESCAPE_RULE
        }
    ]);
    assert.ok(lines.some(l => l.endsWith(', 1 decided under an older rule taken again')));
});

test('collect: at most REDECIDE_PER_RUN rows are decided again in a run, newest merge first', async () => {
    const n = REDECIDE_PER_RUN + 2;
    const merged = i => new Date(Date.parse(MERGED) + i * 60_000).toISOString();
    const rows = Array.from({ length: n }, (_, i) => ({
        ...stored_row(200 + i, 0, 'v1'),
        merged_at: merged(i)
    }));
    const nodes = rows.map((r, i) => pr_node(r.pr, { merged_at: merged(i) }));
    const db = fake_db(rows);
    await collect({ gh: fake_github(nodes), db, project: PROJECT, log: quiet });
    const updated = db.updates.map(u => u._id);
    assert.equal(updated.length, REDECIDE_PER_RUN);
    assert.ok(!updated.includes('w200') && !updated.includes('w201'));
    assert.ok(db.updates.every(u => u.escape_rule === ESCAPE_RULE));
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
