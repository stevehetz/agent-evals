import { test } from 'node:test';
import assert from 'node:assert/strict';
import { collect_all, is_no_access, project_error } from '../lib/collect.mjs';

const row = (project, repo) => ({ project, repo, agent_workflows: 'implement,review', active: 1 });

const ROWS = [
    row('invokedb', 'stevehetzl/invokedb'),
    row('replay', 'stevehetzl/pipeline-sandbox'),
    row('agent-console', 'stevehetzl/agent-console')
];

const NOT_FOUND = new Error(
    'GraphQL: [{"type":"NOT_FOUND","path":["repository"],"message":"Could not resolve to a Repository with the name \'stevehetzl/pipeline-sandbox\'."}]'
);

function run(rows, collect_project, extra = {}) {
    const warnings = [];
    const collected = [];
    const db = { calls: 1, query_all: async () => rows };
    const gh = { calls: 0 };
    const done = collect_all({
        gh: /** @type {any} */ (gh),
        db: /** @type {any} */ (db),
        log: () => {},
        warn: msg => warnings.push(msg),
        collect_project: /** @type {any} */ (
            async o => {
                collected.push(o.project.project);
                return collect_project(o);
            }
        ),
        ...extra
    });
    return done.then(summary => ({ summary, warnings, collected }));
}

test('collect_all: a project GitHub won\'t read is skipped with a warning, the rest collected', async () => {
    const { summary, warnings, collected } = await run(ROWS, async ({ project }) => {
        if (project.project === 'replay') throw NOT_FOUND;
        return { runs: 2 };
    });
    assert.deepEqual(collected, ['invokedb', 'replay', 'agent-console']);
    assert.deepEqual(summary.invokedb, { runs: 2 });
    assert.deepEqual(summary['agent-console'], { runs: 2 });
    assert.deepEqual(summary.failed, ['replay']);
    assert.equal(summary.all_failed, false);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /^replay \(stevehetzl\/pipeline-sandbox\) skipped: /);
    assert.match(warnings[0], /token can't read stevehetzl\/pipeline-sandbox/);
    assert.match(warnings[0], /COLLECT_GITHUB_TOKEN/);
    assert.equal(summary.replay.error, warnings[0]);
});

test('collect_all: all_failed only when every project failed', async () => {
    const { summary, warnings } = await run(ROWS, async () => {
        throw new Error('InvokeDB: HTTP 500');
    });
    assert.equal(summary.all_failed, true);
    assert.deepEqual(summary.failed, ['invokedb', 'replay', 'agent-console']);
    assert.equal(warnings.length, 3);
});

test('collect_all: nothing failed, no failed list and all_failed false', async () => {
    const { summary, warnings } = await run(ROWS, async () => ({ runs: 0 }));
    assert.equal(summary.failed, undefined);
    assert.equal(summary.all_failed, false);
    assert.deepEqual(warnings, []);
});

test('collect_all: only one project, and it fails', async () => {
    const { summary, collected } = await run(ROWS, async () => {
        throw NOT_FOUND;
    }, { only: 'replay' });
    assert.deepEqual(collected, ['replay']);
    assert.equal(summary.all_failed, true);
});

test('is_no_access: GitHub NOT_FOUND, 403 and 404, not other errors', () => {
    assert.equal(is_no_access(NOT_FOUND), true);
    assert.equal(is_no_access(new Error('GET /repos/a/b/actions/runs: HTTP 404 {}')), true);
    assert.equal(is_no_access(new Error('GET /repos/a/b/pulls: HTTP 403 forbidden')), true);
    assert.equal(is_no_access(new Error('GET /x: HTTP 500 oops')), false);
    assert.equal(is_no_access(new Error('log of job 7: HTTP 403')), true);
    assert.equal(is_no_access(new Error('InvokeDB: HTTP 4040')), false);
    assert.equal(is_no_access('plain'), false);
});

test('is_no_access: InvokeDB errors are never GitHub no-access', () => {
    assert.equal(is_no_access(new Error('create runs: HTTP 403 {"error":"forbidden"}')), false);
    assert.equal(is_no_access(new Error('query work_items: HTTP 404 not found')), false);
    assert.equal(is_no_access(new Error('query runs: HTTP 400 NOT_FOUND')), false);
});

test('project_error: an InvokeDB 403 keeps its message, not the GitHub token hint', () => {
    const msg = project_error(
        { project: 'invokedb', repo: 'stevehetzl/invokedb' },
        new Error('create runs: HTTP 403 forbidden')
    );
    assert.equal(msg, 'invokedb (stevehetzl/invokedb) skipped: create runs: HTTP 403 forbidden');
});

test('project_error: other errors keep their message on one line', () => {
    const msg = project_error(
        { project: 'invokedb', repo: 'stevehetzl/invokedb' },
        new Error('InvokeDB query:\n  HTTP 500')
    );
    assert.equal(msg, 'invokedb (stevehetzl/invokedb) skipped: InvokeDB query: HTTP 500');
});
