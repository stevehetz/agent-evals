import { test } from 'node:test';
import assert from 'node:assert/strict';
import { current_results, eval_summary, judgment_kind, parse_details } from '../lib/eval-stats.mjs';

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

test('eval_summary: per judge, by week, the failures and the cost', () => {
    const s = eval_summary(RESULTS, ITEMS, { judges: JUDGES });
    const [scope, quality] = s.per_judge;
    assert.deepEqual(
        [scope.judged, scope.decided, scope.passed, scope.no_score, scope.pass_rate],
        [3, 2, 1, 1, 0.5]
    );
    assert.equal(scope.mean_score, 0.5);
    assert.deepEqual([quality.judged, quality.decided, quality.passed], [3, 3, 2]);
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
    assert.equal(Math.round(s.cost_usd * 100) / 100, 0.06);
});

test('a Done-when PR with only partly-met gaps is listed apart from the failures, and the counts match (#162)', () => {
    const judges = [{ judge: 'done_when', version: 2, label: 'Done when', question: 'q' }];
    const items = v => JSON.stringify({ items: v.map(verdict => ({ text: 't', verdict, evidence: '' })) });
    const dw = (pr, passed, score, verdicts) => ({
        pr,
        judge: 'done_when',
        judge_version: 2,
        passed,
        score,
        reasoning: 'r',
        details: items(verdicts)
    });
    const results = [
        dw(14, 1, 0.83, ['met', 'met', 'partly', 'cannot_tell']),
        dw(16, 1, 0.75, ['met', 'partly']),
        dw(17, 0, 0.5, ['met', 'not_met']),
        dw(18, 1, 1, ['met', 'cannot_tell']),
        dw(19, null, null, ['cannot_tell'])
    ];
    const s = eval_summary(results, [], { judges });
    assert.deepEqual(s.failed.map(f => f.pr), [17]);
    assert.deepEqual(s.partly.map(f => f.pr), [16, 14]); // lowest score first
    const [j] = s.per_judge;
    assert.deepEqual([j.decided, j.passed, j.failed, j.partly, j.pass_rate], [4, 3, 1, 2, 0.75]);
    assert.equal(j.failed, s.failed.length);
    assert.equal(j.partly, s.partly.length);
    assert.deepEqual(results.map(judgment_kind), ['partly', 'partly', 'failed', 'passed', null]);
    // other judges' passes are plain passes, and a failure stays one whatever its details
    assert.equal(judgment_kind({ passed: 1, details: '{"verdict":"minor_extras"}' }), 'passed');
    assert.equal(judgment_kind({ passed: 0, details: items(['partly']) }), 'failed');
});

test('parse_details reads JSON and shrugs at anything else', () => {
    assert.deepEqual(parse_details('{"a":1}'), { a: 1 });
    assert.equal(parse_details('nope'), null);
    assert.equal(parse_details(null), null);
});
