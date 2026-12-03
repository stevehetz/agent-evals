import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    current_results,
    eval_summary,
    judgment_kind,
    judgments_query,
    judgments_search,
    judgments_view,
    parse_details
} from '../lib/eval-stats.mjs';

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
    const failed = s.judgments.filter(j => j.kind === 'failed');
    assert.deepEqual(
        failed.map(f => [f.pr, f.judge, f.issue]),
        [
            [2, 'scope', 12],
            [2, 'quality', 12]
        ]
    );
    assert.deepEqual(failed[0].details, { verdict: 'out_of_scope' });
    assert.equal(s.judgments.length, 6); // every judgment of the current versions (#168)
    assert.equal(s.judgments.find(j => j.pr === 3 && j.judge === 'scope')?.kind, 'none');
    assert.equal(s.judgments.find(j => j.pr === 1)?.at, Date.parse('2026-11-17T10:00:00.000Z'));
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
    const of = outcome => judgments_view(s.judgments, { outcome, judge: 'all', sort: 'lowest' }, { judges });
    assert.deepEqual(of('failed').list.map(f => f.pr), [17]);
    assert.deepEqual(of('partly').list.map(f => f.pr), [16, 14]); // lowest score first
    const [j] = s.per_judge;
    assert.deepEqual([j.decided, j.passed, j.failed, j.partly, j.pass_rate], [4, 3, 1, 2, 0.75]);
    assert.equal(j.failed, of('failed').total);
    assert.equal(j.partly, of('partly').total);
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

// (#168) The Judgments list: every judgment, filtered, sorted and paged from the URL
const TWO = [
    { judge: 'scope', version: 2, label: 'Scope', question: 'q1' },
    { judge: 'quality', version: 1, label: 'Code quality', question: 'q2' }
];
const jm = (pr, judge, kind, score, at) => ({ pr, judge, kind, score, at, issue: null, label: judge });
const DAY = 86_400_000;
const LIST = [
    jm(1, 'scope', 'passed', 1, 1 * DAY),
    jm(1, 'quality', 'failed', 0.25, 1 * DAY),
    jm(2, 'quality', 'passed', 0.75, 3 * DAY),
    jm(2, 'scope', 'failed', 0, 3 * DAY),
    jm(3, 'scope', 'none', null, 2 * DAY),
    jm(4, 'quality', 'partly', 0.5, null),
    jm(5, 'scope', 'passed', 1, 2 * DAY)
];
const view = (q, per) =>
    judgments_view(LIST, { outcome: 'all', judge: 'all', sort: 'newest', ...q }, { judges: TWO, per });
const keys = v => v.list.map(j => j.pr + ':' + j.judge);

test('judgments_view: newest first by the merge, undated last, then the PR and the judges’ order', () => {
    assert.deepEqual(keys(view({})), [
        '2:scope',
        '2:quality',
        '5:scope',
        '3:scope',
        '1:scope',
        '1:quality',
        '4:quality'
    ]);
    assert.equal(view({}).total, 7);
});

test('judgments_view: lowest score first, unscored last, ties newest first', () => {
    assert.deepEqual(keys(view({ sort: 'lowest' })), [
        '2:scope',
        '1:quality',
        '4:quality',
        '2:quality',
        '5:scope',
        '1:scope',
        '3:scope'
    ]);
});

test('judgments_view: filters by outcome and judge, each count what its link would list', () => {
    assert.deepEqual(keys(view({ outcome: 'failed' })), ['2:scope', '1:quality']);
    assert.deepEqual(keys(view({ judge: 'scope', outcome: 'passed' })), ['5:scope', '1:scope']);
    const v = view({ judge: 'scope' });
    assert.deepEqual(v.counts.outcomes, { all: 4, failed: 1, partly: 0, passed: 2 });
    assert.deepEqual(v.counts.judges, { all: 7, scope: 4, quality: 3 });
    const f = view({ outcome: 'failed' });
    assert.deepEqual(f.counts.judges, { all: 2, scope: 1, quality: 1 });
    assert.deepEqual(f.counts.outcomes, { all: 7, failed: 2, partly: 1, passed: 3 });
});

test('judgments_view: pages of `per`, a page past the end the last one, 50 by default', () => {
    const p2 = view({ page: '2' }, 3);
    assert.deepEqual(keys(p2), ['3:scope', '1:scope', '1:quality']);
    assert.deepEqual([p2.page.page, p2.page.pages, p2.page.start, p2.page.end, p2.total], [2, 3, 3, 6, 7]);
    assert.deepEqual(keys(view({ page: '9' }, 3)), ['4:quality']);
    assert.deepEqual(keys(view({ page: 'x' }, 3)), ['2:scope', '2:quality', '5:scope']);
    const none = view({ outcome: 'partly', judge: 'scope' }, 3);
    assert.deepEqual([none.total, none.list.length, none.page.page, none.page.pages], [0, 0, 1, 1]);
    const many = Array.from({ length: 120 }, (_, i) => jm(i + 1, 'scope', 'passed', 1, i * DAY));
    const q = { outcome: 'all', judge: 'all', sort: 'newest', page: '3' };
    const v = judgments_view(many, q, { judges: TWO });
    assert.deepEqual([v.page.pages, v.page.start, v.page.end, v.list.length, v.total], [3, 100, 120, 20, 120]);
});

test('judgments_query reads the URL, anything unknown its default', () => {
    assert.deepEqual(judgments_query({}, TWO), { outcome: 'all', judge: 'all', sort: 'newest', page: undefined });
    assert.deepEqual(judgments_query({ outcome: 'failed', judge: 'scope', sort: 'lowest', page: '3' }, TWO), {
        outcome: 'failed',
        judge: 'scope',
        sort: 'lowest',
        page: '3'
    });
    assert.deepEqual(judgments_query({ outcome: 'nope', judge: 'done_when', sort: ['lowest', 'newest'] }, TWO), {
        outcome: 'all',
        judge: 'all', // not one of this project's judges
        sort: 'lowest',
        page: undefined
    });
});

test('judgments_search leaves out the defaults and page 1', () => {
    assert.equal(judgments_search({ outcome: 'all', judge: 'all', sort: 'newest', page: 1 }), '');
    assert.equal(judgments_search({ outcome: 'failed', judge: 'scope' }), '?outcome=failed&judge=scope');
    assert.equal(judgments_search({ sort: 'lowest', page: 2 }), '?sort=lowest&page=2');
    assert.equal(judgments_search({ judge: 'done_when', page: 'x' }), '?judge=done_when');
});
