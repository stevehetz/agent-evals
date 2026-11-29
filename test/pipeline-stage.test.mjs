import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    active_agent_runs,
    agent_of,
    ci_by_branch,
    elapsed,
    pipeline_stage,
    run_target,
    runs_for
} from '../lib/pipeline-stage.mjs';

const issue = (labels = [], state = 'open') => ({ kind: 'issue', state, labels });
const pr = (labels = [], state = 'open') => ({ kind: 'pr', state, labels });
const run = (agent, started_at = '2026-11-29T10:00:00Z') => ({
    agent,
    status: 'in_progress',
    started_at,
    url: `https://github.com/o/r/actions/runs/${agent}`
});
const key = s => s?.key ?? null;

test('Queued: an open issue labelled agent, no PR, no implement run', () => {
    assert.equal(key(pipeline_stage(issue(['agent']))), 'queued');
    // a closed (not merged) PR leaves it queued
    assert.equal(
        key(pipeline_stage(issue(['agent']), { pr: { number: 3, state: 'closed' } })),
        'queued'
    );
});

test('an open issue without agent and no PR has not started', () => {
    const s = pipeline_stage(issue(['enhancement']));
    assert.equal(s.key, 'not_started');
    assert.equal(s.label, 'Not started');
});

test('Implementing: an implement run in progress, linked', () => {
    const r = run('implement');
    const s = pipeline_stage(issue(['agent']), { runs: [r] });
    assert.equal(s.key, 'implementing');
    assert.equal(s.label, 'Implementing');
    assert.equal(s.run, r);
});

test('In review: an open PR with no review label, or a review run in progress', () => {
    assert.equal(key(pipeline_stage(pr(['agent-pr']))), 'in_review');
    assert.equal(key(pipeline_stage(pr(['agent-pr', 'review-ok']), { runs: [run('review')] })), 'in_review');
    // an issue whose linked PR is open
    assert.equal(
        key(pipeline_stage(issue(['agent']), { pr: { number: 4, state: 'open', labels: ['agent-pr'] } })),
        'in_review'
    );
});

test('Revising: review-changes, or a revise run in progress', () => {
    assert.equal(key(pipeline_stage(pr(['agent-pr', 'review-changes']))), 'revising');
    assert.equal(key(pipeline_stage(pr(['agent-pr']), { runs: [run('revise')] })), 'revising');
    assert.equal(
        key(pipeline_stage(issue([]), { pr: { number: 4, state: 'open', labels: ['review-changes'] } })),
        'revising'
    );
});

test('Fixing CI: CI failed, or a repair run in progress', () => {
    assert.equal(key(pipeline_stage(pr(['agent-pr', 'review-ok']), { ci: 'failure' })), 'fixing_ci');
    assert.equal(key(pipeline_stage(pr(['agent-pr']), { runs: [run('repair')] })), 'fixing_ci');
});

test('Resolving conflicts: a resolve run in progress', () => {
    assert.equal(key(pipeline_stage(pr(['agent-pr', 'review-ok']), { runs: [run('resolve')] })), 'resolving');
});

test('Ready to merge: review-ok and CI passed (or unknown); CI still running is in review', () => {
    assert.equal(key(pipeline_stage(pr(['review-ok']), { ci: 'success' })), 'ready');
    assert.equal(key(pipeline_stage(pr(['review-ok']))), 'ready');
    const s = pipeline_stage(pr(['review-ok']), { ci: 'pending' });
    assert.equal(s.key, 'in_review');
    assert.equal(s.detail, 'CI running');
});

test('Waiting on owner: hold, needs-owner or agent-stuck, saying which in words', () => {
    const words = { hold: 'held', 'needs-owner': 'needs your review', 'agent-stuck': 'agent stuck' };
    for (const [l, w] of Object.entries(words)) {
        const s = pipeline_stage(pr(['agent-pr', l]));
        assert.equal(s.key, 'owner');
        assert.equal(s.detail, w);
    }
    // on an issue, or on its open PR, which is named so it doesn't read as the issue's label
    assert.equal(pipeline_stage(issue(['agent', 'agent-stuck'])).detail, 'agent stuck');
    assert.equal(
        pipeline_stage(issue(['agent']), { pr: { number: 64, state: 'open', labels: ['hold'] } }).detail,
        'PR #64 held'
    );
    // a merged PR's labels don't hold the issue
    assert.notEqual(
        pipeline_stage(issue(['agent']), { pr: { number: 64, state: 'merged', labels: ['hold'] } }).key,
        'owner'
    );
});

test('a PR with both hold and review-ok waits on the owner', () => {
    const s = pipeline_stage(pr(['agent-pr', 'review-ok', 'hold']), { ci: 'success' });
    assert.equal(s.key, 'owner');
    assert.equal(s.detail, 'held');
    assert.equal(s.label, 'Waiting on owner');
});

test('a run in progress comes before the owner labels', () => {
    assert.equal(key(pipeline_stage(pr(['agent-stuck']), { runs: [run('repair')] })), 'fixing_ci');
});

test('the newest run in progress decides; other workflows are ignored', () => {
    const s = pipeline_stage(pr([]), {
        runs: [run('review', '2026-11-29T10:00:00Z'), run('resolve', '2026-11-29T10:05:00Z'), run('ci', '2026-11-29T10:09:00Z')]
    });
    assert.equal(s.key, 'resolving');
});

test('an open issue with a merged PR is Merged; a closed issue shows nothing', () => {
    assert.equal(key(pipeline_stage(issue(['agent']), { pr: { number: 5, state: 'merged' } })), 'merged');
    assert.equal(pipeline_stage(issue(['agent'], 'closed'), { pr: { number: 5, state: 'merged' } }), null);
});

test('Merged / Closed rows show none, nor drafts', () => {
    assert.equal(pipeline_stage(pr(['review-ok'], 'merged')), null);
    assert.equal(pipeline_stage(pr([], 'closed')), null);
    assert.equal(pipeline_stage(issue([], 'closed')), null);
    assert.equal(pipeline_stage({ kind: 'draft', state: 'open', labels: [] }), null);
    // even with a run going
    assert.equal(pipeline_stage(pr([], 'merged'), { runs: [run('review')] }), null);
});

test('agent_of names a workflow by its file', () => {
    assert.equal(agent_of('.github/workflows/implement.yml'), 'implement');
    assert.equal(agent_of('review'), 'review');
    assert.equal(agent_of(null), '');
});

test('run_target: the PR by its list or head branch, the issue by branch or implement title', () => {
    const prs = [{ number: 60, head: '50-pipeline-stage' }];
    assert.deepEqual(run_target({ path: 'x/review.yml', head_branch: '50-pipeline-stage' }, prs), {
        pr: 60,
        issue: 50
    });
    assert.deepEqual(
        run_target({ path: 'x/revise.yml', head_branch: 'other', pull_requests: [{ number: 7 }] }, prs),
        { pr: 7, issue: null }
    );
    assert.deepEqual(
        run_target({ path: '.github/workflows/implement.yml', head_branch: 'main', display_title: 'Implement #42' }),
        { pr: null, issue: 42 }
    );
    // a dispatched implement run with only the workflow's name names nothing
    assert.deepEqual(
        run_target({ path: '.github/workflows/implement.yml', head_branch: 'main', display_title: 'Implement' }),
        { pr: null, issue: null }
    );
    // `#N` only counts for implement
    assert.deepEqual(run_target({ path: 'x/resolve.yml', head_branch: 'main', display_title: 'Fix #3' }), {
        pr: null,
        issue: null
    });
});

test('active_agent_runs keeps the stage agents once each, newest first', () => {
    const runs = [
        { id: 1, path: '.github/workflows/ci.yml', status: 'in_progress', head_branch: 'a' },
        { id: 2, path: '.github/workflows/review.yml', status: 'in_progress', head_branch: '9-x', run_started_at: '2026-11-29T10:00:00Z', html_url: 'u2' },
        { id: 3, path: '.github/workflows/implement.yml', status: 'queued', head_branch: 'main', created_at: '2026-11-29T10:05:00Z', html_url: 'u3' },
        { id: 2, path: '.github/workflows/review.yml', status: 'in_progress', head_branch: '9-x' }
    ];
    const out = active_agent_runs('o/r', runs, [{ number: 12, head: '9-x' }]);
    assert.deepEqual(
        out.map(r => [r.id, r.agent, r.status, r.pr, r.issue, r.url]),
        [
            [3, 'implement', 'queued', null, null, 'u3'],
            [2, 'review', 'in_progress', 12, 9, 'u2']
        ]
    );
    assert.equal(out[0].repo, 'o/r');
});

test('ci_by_branch: the newest CI run per branch', () => {
    const runs = [
        { path: 'w/ci.yml', head_branch: 'a', status: 'completed', conclusion: 'failure', run_started_at: '2026-11-29T09:00:00Z' },
        { path: 'w/ci.yml', head_branch: 'a', status: 'completed', conclusion: 'success', run_started_at: '2026-11-29T10:00:00Z' },
        { path: 'w/ci.yml', head_branch: 'b', status: 'completed', conclusion: 'success', run_started_at: '2026-11-29T09:00:00Z' },
        { path: 'w/ci.yml', head_branch: 'b', status: 'completed', conclusion: 'cancelled', run_started_at: '2026-11-29T10:00:00Z' },
        { path: 'w/ci.yml', head_branch: 'c', status: 'in_progress', run_started_at: '2026-11-29T10:00:00Z' },
        { path: 'w/review.yml', head_branch: 'd', status: 'completed', conclusion: 'failure' }
    ];
    assert.deepEqual(ci_by_branch(runs), { a: 'success', b: 'failure', c: 'pending' });
    assert.deepEqual(ci_by_branch(runs, ['check']), {});
});

test('runs_for matches a row by its issue, its PR or its linked PR, in its repo', () => {
    const runs = [
        { repo: 'o/r', pr: 12, issue: 9 },
        { repo: 'o/r', pr: null, issue: 5 },
        { repo: 'o/other', pr: null, issue: 5 }
    ];
    assert.equal(runs_for({ kind: 'issue', repo: 'o/r', number: 5 }, runs).length, 1);
    assert.equal(runs_for({ kind: 'issue', repo: 'o/r', number: 8, pr: 12 }, runs).length, 1);
    assert.equal(runs_for({ kind: 'pr', repo: 'o/r', number: 12 }, runs).length, 1);
    assert.equal(runs_for({ kind: 'pr', repo: 'o/r', number: 9 }, runs).length, 0);
    assert.equal(runs_for({ kind: 'draft', repo: null, number: null }, runs).length, 0);
});

test('elapsed is short', () => {
    const now = Date.parse('2026-11-29T11:00:00Z');
    assert.equal(elapsed('2026-11-29T10:59:15Z', now), '45s');
    assert.equal(elapsed('2026-11-29T10:56:00Z', now), '4m');
    assert.equal(elapsed('2026-11-29T09:55:00Z', now), '1h 5m');
    assert.equal(elapsed(null, now), null);
});
