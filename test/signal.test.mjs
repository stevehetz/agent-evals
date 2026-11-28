import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    build_work_item,
    first_ci_at,
    first_completed,
    is_final,
    outcome
} from '../lib/signal.mjs';

const wf = (created_at, updated_at, conclusion = 'success') => ({
    status: 'completed',
    conclusion,
    created_at,
    updated_at
});

const PR = {
    number: 347,
    state: 'MERGED',
    created_at: '2026-11-28T12:05:30Z',
    merged_at: '2026-11-28T12:30:00Z',
    additions: 40,
    deletions: 12,
    labels: ['agent-pr', 'review-ok'],
    label_events: [
        { name: 'agent-pr', at: '2026-11-28T12:05:31Z' },
        { name: 'review-changes', at: '2026-11-28T12:09:00Z' },
        { name: 'review-ok', at: '2026-11-28T12:20:00Z' },
        { name: 'review-changes', at: '2026-11-28T12:08:00Z' }
    ],
    issue: {
        number: 345,
        labels: ['enhancement'],
        label_events: [
            { name: 'enhancement', at: '2026-11-28T11:00:00Z' },
            { name: 'agent', at: '2026-11-28T11:59:00Z' },
            { name: 'agent', at: '2026-11-28T13:00:00Z' }
        ]
    }
};

test('build_work_item: every time-to-signal timestamp', () => {
    const item = build_work_item({
        pr: PR,
        ci_runs: [
            wf('2026-11-28T12:10:00Z', '2026-11-28T12:15:00Z'),
            wf('2026-11-28T12:05:35Z', '2026-11-28T12:07:00Z', 'failure'),
            { status: 'in_progress', created_at: '2026-11-28T12:05:31Z', updated_at: 'x' }
        ],
        cd_runs: [
            wf('2026-11-28T12:00:00Z', '2026-11-28T12:04:00Z'), // before the merge
            wf('2026-11-28T12:36:00Z', '2026-11-28T12:40:00Z'),
            wf('2026-11-28T12:31:00Z', '2026-11-28T12:33:00Z', 'failure'),
            wf('2026-11-28T12:45:00Z', '2026-11-28T12:49:00Z')
        ],
        e2e_runs: [
            wf('2026-11-28T12:39:30Z', '2026-11-28T12:42:00Z'), // inside the minute of slack
            wf('2026-11-28T12:41:00Z', '2026-11-28T12:43:00Z')
        ],
        runs: [
            { pr: 347, agent: 'implement', cost_usd: 1.25 },
            { pr: 347, agent: 'repair', cost_usd: 0.5 },
            { pr: 347, agent: 'review', cost_usd: null },
            { pr: 999, agent: 'implement', cost_usd: 9 }
        ]
    });
    assert.deepEqual(item, {
        issue: 345,
        pr: 347,
        labelled_at: '2026-11-28T11:59:00Z',
        pr_opened_at: '2026-11-28T12:05:30Z',
        first_ci_at: '2026-11-28T12:07:00Z',
        first_verdict_at: '2026-11-28T12:08:00Z',
        merged_at: '2026-11-28T12:30:00Z',
        deployed_at: '2026-11-28T12:40:00Z',
        e2e_at: '2026-11-28T12:42:00Z',
        review_rounds: 2,
        repairs: 1,
        outcome: 'merged',
        cost_usd: 1.75,
        lines_changed: 52
    });
    // Final once its escape (lib/escapes.mjs) is decided too
    assert.equal(is_final(item), false);
    assert.equal(is_final({ ...item, escaped: null }), false);
    assert.equal(is_final({ ...item, escaped: 0 }), true);
    assert.equal(is_final({ ...item, escaped: 1 }), true);
});

test('an open PR has no merge, deploy or E2E, and is not final', () => {
    const item = build_work_item({
        pr: { ...PR, state: 'OPEN', merged_at: null, issue: null, label_events: [] },
        ci_runs: [],
        cd_runs: [wf('2026-11-28T12:36:00Z', '2026-11-28T12:40:00Z')],
        e2e_runs: [wf('2026-11-28T12:41:00Z', '2026-11-28T12:43:00Z')],
        runs: []
    });
    assert.equal(item.issue, null);
    assert.equal(item.labelled_at, null);
    assert.equal(item.first_ci_at, null);
    assert.equal(item.first_verdict_at, null);
    assert.equal(item.deployed_at, null);
    assert.equal(item.e2e_at, null);
    assert.equal(item.cost_usd, 0);
    assert.equal(is_final(item), false);
    assert.equal(is_final({ outcome: 'merged', e2e_at: null }), false);
    assert.equal(is_final({ outcome: 'closed' }), true);
});

test('outcome reads the state, then the PR and issue labels', () => {
    assert.equal(outcome({ state: 'CLOSED' }), 'closed');
    assert.equal(outcome({ state: 'OPEN', labels: [], issue: { labels: ['agent-stuck'] } }), 'stuck');
    assert.equal(outcome({ state: 'OPEN', labels: ['needs-owner'], issue: null }), 'held');
    assert.equal(outcome({ state: 'OPEN', labels: [], issue: null }), 'open');
});

test('first_ci_at ignores runs from before the PR opened', () => {
    const at = first_ci_at(
        [wf('2026-11-28T10:00:00Z', '2026-11-28T10:05:00Z'), wf('2026-11-28T12:06:00Z', '2026-11-28T12:09:00Z')],
        '2026-11-28T12:05:30Z'
    );
    assert.equal(at, '2026-11-28T12:09:00Z');
});

test('first_completed takes the earliest success at or after the time', () => {
    const runs = [
        wf('2026-11-28T12:50:00Z', '2026-11-28T12:55:00Z'),
        wf('2026-11-28T12:40:00Z', '2026-11-28T12:44:00Z', 'cancelled'),
        wf('2026-11-28T12:45:00Z', '2026-11-28T12:47:00Z')
    ];
    assert.equal(first_completed(runs, '2026-11-28T12:40:00Z', 0).updated_at, '2026-11-28T12:47:00Z');
    assert.equal(first_completed(runs, '2026-11-28T13:00:00Z', 0), null);
});
