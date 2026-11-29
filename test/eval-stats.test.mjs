import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agreement, current_results, eval_summary, parse_details } from '../lib/eval-stats.mjs';

const JUDGES = [
    { judge: 'scope', version: 2, label: 'Scope', question: 'q1' },
    { judge: 'quality', version: 1, label: 'Code quality', question: 'q2' }
];

const r = (pr, judge, passed, score, extra = {}) => ({
    pr,
    judge,
    judge_version: judge === 'scope' ? 2 : 1,
    passed,
    score,
    cost_usd: 0.01,
    reasoning: `${judge} on ${pr}`,
    details: null,
    ...extra
});

const ITEMS = [
    { pr: 1, issue: 11, merged_at: '2026-11-17T10:00:00.000Z' }, // a Tuesday: week of 11-16
    { pr: 2, issue: 12, merged_at: '2026-11-24T10:00:00.000Z' }, // week of 11-23
    { pr: 3, issue: 13, merged_at: null, pr_opened_at: '2026-11-25 03:00:00 PM' } // closed
];

const RESULTS = [
    r(1, 'scope', 1, 1),
    r(2, 'scope', 0, 0, { details: '{"verdict":"out_of_scope"}' }),
    r(3, 'scope', null, null),
    r(1, 'quality', 1, 0.75),
    r(2, 'quality', 0, 0.25),
    r(3, 'quality', 1, 1),
    r(2, 'scope', 1, 1, { judge_version: 1 }) // an older version: ignored
];

test('current_results keeps only each judge’s current version', () => {
    assert.equal(current_results(RESULTS, JUDGES).length, 6);
});

test('agreement counts matches, and which way the judge erred', () => {
    const labels = [
        { pr: 1, passed: 1 },
        { pr: 2, passed: 1 }, // judge failed it: stricter
        { pr: 3, passed: 0 }, // judge has no verdict: not counted
        { pr: 9, passed: 1 } // not judged: not counted
    ];
    const a = agreement(current_results(RESULTS, JUDGES).filter(x => x.judge === 'scope'), labels);
    assert.deepEqual(a, { n: 2, agree: 1, stricter: 1, looser: 0, rate: 0.5 });
    assert.equal(agreement([], []).rate, null);
});

test('eval_summary: per judge, by week, the failures and the cost', () => {
    const labels = [
        { pr: 2, judge: 'quality', passed: 1 },
        { pr: 1, judge: 'quality', passed: null }
    ];
    const s = eval_summary(RESULTS, labels, ITEMS, { judges: JUDGES });
    const [scope, quality] = s.per_judge;
    assert.deepEqual(
        [scope.judged, scope.decided, scope.passed, scope.no_score, scope.pass_rate],
        [3, 2, 1, 1, 0.5]
    );
    assert.equal(scope.mean_score, 0.5);
    assert.deepEqual([quality.agreement.n, quality.agreement.looser, quality.agreement.stricter], [1, 0, 1]);
    assert.equal(quality.labels_waiting, 1);
    assert.deepEqual(
        s.by_week.map(w => [w.week, w.judges.scope?.rate ?? null, w.judges.quality?.rate ?? null]),
        [
            ['2026-11-16', 1, 1],
            ['2026-11-23', 0, 0.5]
        ]
    );
    assert.deepEqual(
        s.failed.map(f => [f.pr, f.judge, f.issue]),
        [
            [2, 'scope', 12],
            [2, 'quality', 12]
        ]
    );
    assert.deepEqual(s.failed[0].details, { verdict: 'out_of_scope' });
    assert.equal(s.prs, 3);
    assert.equal(s.labelled_prs, 1);
    assert.equal(Math.round(s.cost_usd * 100) / 100, 0.06);
});

test('parse_details reads JSON and shrugs at anything else', () => {
    assert.deepEqual(parse_details('{"a":1}'), { a: 1 });
    assert.equal(parse_details('nope'), null);
    assert.equal(parse_details(null), null);
});
