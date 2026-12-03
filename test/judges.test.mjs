import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    CELL_MAX,
    JUDGES,
    JUDGE_BY_NAME,
    cannot_judge,
    ci_conclusion,
    clip,
    cost_usd,
    diff_text,
    done_when_items,
    fit_details,
    pending,
    read_answer,
    item_result_id,
    replay_result_id,
    result_id,
    result_row,
    system_prompt,
    user_prompt,
    judge_row
} from '../lib/judges.mjs';

test('every judge row fits an InvokeDB cell, even a rubric longer than one (#173)', () => {
    for (const j of JUDGES) {
        const row = judge_row(j);
        assert.ok(row.rubric.length <= CELL_MAX, `${j.judge} v${j.version}`);
        assert.equal(row.rubric.slice(0, 200), system_prompt(j).slice(0, 200));
    }
    const long = JUDGES.find(j => system_prompt(j).length > CELL_MAX);
    if (long) assert.ok(judge_row(long).rubric.endsWith('…'));
});

const scope = JUDGE_BY_NAME.scope;
const done_when = JUDGE_BY_NAME.done_when;
const quality = JUDGE_BY_NAME.quality;

const SUBJECT = {
    repo: 'o/r',
    pr: { number: 7, title: 'Add x', body: 'Does x.' },
    issue: { number: 3, title: 'Add x', body: '**Done when**\n- [ ] x works\n- [x] tests' },
    owner_comments: ['Use y for it.'],
    diff: { text: '--- a.js (modified, +1 -0)\n+x', omitted: [{ file: 'package-lock.json', why: 'lockfile' }] },
    agents_md: '# Rules',
    done_when: ['x works', 'tests']
};

test('done_when_items reads the checklist after its heading, up to the next heading', () => {
    const body = [
        'Context',
        '- [ ] not this one',
        '',
        '**Done when**',
        '- [ ] The page loads',
        '- [x] Tests pass',
        '* [ ] Docs updated  ',
        '',
        '## Notes',
        '- [ ] later'
    ].join('\n');
    assert.deepEqual(done_when_items(body), ['The page loads', 'Tests pass', 'Docs updated']);
});

test('done_when_items takes every checkbox without a heading, and none from an empty body', () => {
    assert.deepEqual(done_when_items('- [ ] a\ntext\n- [X] b'), ['a', 'b']);
    assert.deepEqual(done_when_items(null), []);
    assert.deepEqual(done_when_items('Done when it works.'), []);
});

test('diff_text lists lockfiles, patchless files and what goes over the budget', () => {
    const files = [
        { filename: 'a.js', status: 'modified', additions: 1, deletions: 0, patch: '+a' },
        { filename: 'package-lock.json', status: 'modified', additions: 900, deletions: 2, patch: '+x' },
        { filename: 'logo.png', status: 'added', additions: 0, deletions: 0 },
        { filename: 'big.js', status: 'added', additions: 5, deletions: 0, patch: '+'.repeat(500) },
        { filename: 'b.js', status: 'modified', additions: 1, deletions: 1, patch: '-b\n+c' }
    ];
    const d = diff_text(files, 200);
    assert.match(d.text, /--- a\.js \(modified, \+1 -0\)\n\+a/);
    assert.match(d.text, /--- b\.js/);
    assert.doesNotMatch(d.text, /big\.js|package-lock/);
    assert.deepEqual(
        d.omitted.map(o => [o.file, o.why]),
        [
            ['package-lock.json', 'lockfile'],
            ['logo.png', 'no text diff (binary or too large)'],
            ['big.js', 'over the size limit for one judgment']
        ]
    );
});

test('user_prompt carries what each judge uses', () => {
    const s = user_prompt(scope, SUBJECT);
    assert.match(s, /<issue number="3">/);
    assert.match(s, /<owner_comments>\nUse y for it\./);
    assert.match(s, /<files_not_shown>\npackage-lock\.json: lockfile/);
    assert.doesNotMatch(s, /<done_when>|<agents_md>/);
    assert.match(user_prompt(done_when, SUBJECT), /<done_when>\n1\. x works\n2\. tests\n<\/done_when>/);
    assert.match(user_prompt(quality, SUBJECT), /<agents_md>\n# Rules/);
});

test('only the Done-when judge gets the CI result and the review verdict (#162)', () => {
    const subject = {
        ...SUBJECT,
        ci: { workflow: 'ci', sha: 'abcdef1234567', conclusion: 'success' },
        review: 'review-ok'
    };
    const p = user_prompt(done_when, subject);
    assert.match(p, /<ci>\nThe CI workflow "ci" on the pull request's last commit \(abcdef1\) passed\.\n<\/ci>/);
    assert.match(p, /<review>\nreview-ok: /);
    // the facts come before the diff
    assert.ok(p.indexOf('<ci>') < p.indexOf('<diff>'));
    for (const j of [scope, quality]) assert.doesNotMatch(user_prompt(j, subject), /<ci>|<review>/);
    assert.match(user_prompt(done_when, { ...subject, ci: { ...subject.ci, conclusion: 'failure' } }), /\) failed\./);
    assert.match(user_prompt(done_when, { ...subject, ci: { ...subject.ci, conclusion: null } }), /no finished result/);
    assert.match(user_prompt(done_when, SUBJECT), /<ci>\nNo CI result: no CI workflow/);
    assert.match(user_prompt(done_when, SUBJECT), /<review>\nNo review verdict/);
    assert.match(user_prompt(done_when, { ...subject, review: 'review-changes' }), /<review>\nreview-changes: /);
});

test('the Done-when rubric says how to use the CI result, and its version moved on (#162)', () => {
    assert.equal(done_when.version, 2);
    const s = system_prompt(done_when);
    assert.match(s, /met when <ci> says they passed, not_met when it says they failed/);
    assert.match(s, /Never use partly because something is unverified at runtime/);
    assert.match(s, /live service, a browser or production/);
    assert.doesNotMatch(system_prompt(scope), /<ci>/);
});

test('ci_conclusion: the newest finished run with a verdict on the commit', () => {
    const run = (head_sha, conclusion, created_at, status = 'completed') => ({ head_sha, conclusion, created_at, status });
    const runs = [
        run('a', 'failure', '2026-12-01T10:00:00Z'),
        run('a', 'success', '2026-12-01T11:00:00Z'),
        run('a', 'cancelled', '2026-12-01T12:00:00Z'),
        run('a', null, '2026-12-01T13:00:00Z', 'in_progress'),
        run('b', 'failure', '2026-12-01T14:00:00Z')
    ];
    assert.equal(ci_conclusion(runs, 'a'), 'success');
    assert.equal(ci_conclusion(runs, 'b'), 'failure');
    assert.equal(ci_conclusion([run('c', 'timed_out', '2026-12-01T10:00:00Z')], 'c'), 'failure');
    assert.equal(ci_conclusion([run('c', 'skipped', '2026-12-01T10:00:00Z')], 'c'), null);
    assert.equal(ci_conclusion([run('c', 'toString', '2026-12-01T10:00:00Z')], 'c'), null);
    assert.equal(ci_conclusion(runs, 'z'), null);
    assert.equal(ci_conclusion(null, 'a'), null);
});

test('cannot_judge without an issue or a checklist', () => {
    assert.equal(cannot_judge(scope, SUBJECT), null);
    assert.match(cannot_judge(scope, { ...SUBJECT, issue: null }), /no issue/);
    assert.match(cannot_judge(done_when, { ...SUBJECT, done_when: [] }), /no "Done when"/);
});

test('read_answer scores scope by its verdict', () => {
    assert.deepEqual(
        [
            read_answer(scope, { verdict: 'in_scope', extras: [], reasoning: ' ok ' }),
            read_answer(scope, { verdict: 'minor_extras', extras: [], reasoning: '' }),
            read_answer(scope, { verdict: 'out_of_scope', extras: [], reasoning: '' })
        ].map(r => [r.score, r.passed]),
        [
            [1, true],
            [0.5, true],
            [0, false]
        ]
    );
    assert.throws(() => read_answer(scope, { verdict: 'maybe', reasoning: '' }), /unknown verdict/);
});

test('read_answer scores done_when over the items it could decide', () => {
    const answer = verdicts => ({
        items: verdicts.map((verdict, i) => ({ item: i + 1, verdict, evidence: '' })),
        reasoning: 'r'
    });
    const three = { ...SUBJECT, done_when: ['a', 'b', 'c'] };
    const r = read_answer(done_when, answer(['met', 'partly', 'cannot_tell']), three);
    assert.equal(r.score, 0.75);
    // #162: partly lowers the score but isn't a failure; an item not met is
    assert.equal(r.passed, true);
    assert.equal(r.details.items[1].text, 'b');
    assert.equal(read_answer(done_when, answer(['met', 'met', 'cannot_tell']), three).passed, true);
    const not_met = read_answer(done_when, answer(['met', 'partly', 'not_met']), three);
    assert.deepEqual([not_met.score, not_met.passed], [0.5, false]);
    const none = read_answer(done_when, answer(['cannot_tell', 'cannot_tell', 'cannot_tell']), three);
    assert.deepEqual([none.score, none.passed], [null, null]);
    assert.throws(() => read_answer(done_when, answer(['met', 'met']), three), /2 of 3 items/);
    assert.throws(
        () => read_answer(done_when, { items: [{ item: 4, verdict: 'met', evidence: '' }] }, three),
        /isn't one of 1\.\.3/
    );
});

test('read_answer scores quality from its rating', () => {
    const r = read_answer(quality, { rating: 4, tests: 'added', findings: [], reasoning: '' });
    assert.deepEqual([r.score, r.passed, r.details.tests], [0.75, true, 'added']);
    assert.equal(read_answer(quality, { rating: 2, tests: 'missing', findings: [] }).passed, false);
    assert.throws(() => read_answer(quality, { rating: 6, tests: 'added', findings: [] }), /1\.\.5/);
});

test('cost_usd prices Haiku 5.5, more past 100K prompt tokens', () => {
    assert.equal(cost_usd('claude-haiku-5-5', { input_tokens: 10_000, output_tokens: 2_000 }), 0.002);
    assert.equal(cost_usd('claude-haiku-5-5', { input_tokens: 200_000, output_tokens: 1_000 }), 0.1025);
    assert.equal(cost_usd('other-model', { input_tokens: 1 }), null);
});

test('result rows carry the judge version in their id; unjudged ones have no score', () => {
    const row = result_row({
        project: 'p',
        pr: 7,
        judge: scope,
        judged: { reasoning: 'The PR names no issue.' },
        model: null,
        cost: 0,
        at: '2026-11-29T00:00:00.000Z'
    });
    assert.equal(row.result_id, 'p:pr:7:scope:v1');
    assert.equal(row.subject, 'pr:7');
    assert.deepEqual([row.score, row.passed, row.details], [null, null, null]);
    const judged = result_row({
        project: 'p',
        pr: 7,
        judge: quality,
        judged: { score: 0.5, passed: true, reasoning: 'r', details: { rating: 3 } },
        model: 'm',
        cost: 0.01,
        at: 'x'
    });
    assert.deepEqual([judged.passed, judged.details, judged.judge_version], [1, '{"rating":3}', 1]);
});

test('fit_details keeps short details whole and shortens long ones to fit a cell', () => {
    const small = { verdict: 'in_scope', extras: [] };
    assert.equal(fit_details(small), JSON.stringify(small));
    const items = Array.from({ length: 6 }, (_, i) => ({
        text: `item ${i}`,
        verdict: 'met',
        evidence: 'x'.repeat(900)
    }));
    const json = fit_details({ items });
    assert.ok(json.length <= CELL_MAX);
    const back = JSON.parse(json);
    assert.equal(back.items.length, 6);
    assert.equal(back.items[0].text, 'item 0');
    assert.match(back.items[0].evidence, /…$/);
    const many = { items: Array.from({ length: 200 }, (_, i) => ({ text: `item ${i}`, verdict: 'met' })) };
    const cut = JSON.parse(fit_details(many));
    assert.ok(cut.items.length < 200);
    assert.equal(cut.items.length + cut.omitted, 200);
    assert.equal(clip('abcdef', 4), 'abc…');
});

test('pending lists finished PRs with judges still to run, newest first', () => {
    const items = [
        { pr: 1, outcome: 'merged' },
        { pr: 2, outcome: 'open' },
        { pr: 3, outcome: 'closed' },
        { pr: null, outcome: 'merged' }
    ];
    const done = JUDGES.map(j => result_id('p', 3, j)).concat(result_id('p', 1, scope));
    const todo = pending(items, done, 'p');
    assert.deepEqual(
        todo.map(t => [t.item.pr, t.judges.map(j => j.judge)]),
        [[1, ['done_when', 'quality']]]
    );
});

const CASE = 'replay-v1:stevehetzl/agent-console#45';

test('a replayed case\'s results are keyed by its label and case, not its PR (#106)', () => {
    assert.equal(replay_result_id('base', CASE, scope), `replay:base:${CASE}:scope:v1`);
    const item = { pr: 9, replay_label: 'base', case_id: CASE };
    assert.equal(item_result_id('replay', item, quality), `replay:base:${CASE}:quality:v1`);
    assert.equal(item_result_id('p', { pr: 9 }, quality), 'p:pr:9:quality:v1');
    const row = result_row({
        project: 'replay',
        pr: 9,
        item,
        judge: done_when,
        judged: { score: 1, passed: true, reasoning: 'r' },
        model: 'm',
        cost: 0.002,
        at: 'x'
    });
    assert.deepEqual(
        [row.result_id, row.subject, row.replay_label, row.case_id, row.pr, row.project],
        [`replay:base:${CASE}:done_when:v${done_when.version}`, `replay:base:${CASE}`, 'base', CASE, 9, 'replay']
    );
    // a real PR's row has no replay columns
    const real = result_row({ project: 'p', pr: 9, item: { pr: 9 }, judge: scope, judged: { reasoning: 'r' }, model: null, cost: 0, at: 'x' });
    assert.equal(real.result_id, 'p:pr:9:scope:v1');
    assert.equal('case_id' in real, false);
});

test('pending judges replayed cases by their own ids, and only those with replays_only', () => {
    const items = [
        { pr: 1, outcome: 'merged', replay_label: 'base', case_id: CASE },
        { pr: 2, outcome: 'merged' }, // a sandbox PR without a marker
        { pr: 3, outcome: 'stuck', replay_label: 'next', case_id: CASE }, // left to the owner
        { pr: 4, outcome: 'open', replay_label: 'next', case_id: 'x' },
        { pr: 5, outcome: 'stuck' } // a real PR still in the works
    ];
    const done = JUDGES.map(j => replay_result_id('base', CASE, j));
    assert.deepEqual(
        pending(items, done, 'replay', { replays_only: true }).map(t => [t.item.pr, t.judges.length]),
        [[3, 3]]
    );
    assert.deepEqual(
        pending(items, done, 'p').map(t => t.item.pr),
        [3, 2]
    );
});

