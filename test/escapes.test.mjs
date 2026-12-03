import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    counts_file,
    escape_rate,
    find_escape,
    fix_candidates,
    fix_kind,
    in_window,
    is_decidable,
    is_excluded_pr,
    is_revert_of
} from '../lib/escapes.mjs';
import { changed_fields, escape_fields } from '../lib/collect.mjs';

const DAY = 24 * 3600 * 1000;
const MERGED = '2026-11-10T12:00:00Z';
const AFTER_WINDOW = Date.parse(MERGED) + 8 * DAY;

const PR = {
    number: 100,
    title: 'Add the export button',
    head: '90-export',
    merged_at: MERGED,
    issue: { number: 90, reopened_at: [] }
};
const FILES = ['app/export.ts', 'lib/csv.ts', 'docs/export.md', 'package-lock.json'];

const day = n => new Date(Date.parse(MERGED) + n * DAY).toISOString();
const bug_fix = (number, merged_at, extra = {}) => ({
    number,
    title: 'Fix the export',
    head: `${number}-fix-export`,
    author: 'claude',
    merged_at,
    closing_labels: ['bug'],
    ...extra
});

const run = ({ prs, files_of = {}, pr = PR, files = FILES, runs = [], now = AFTER_WINDOW }) =>
    find_escape({
        pr,
        files,
        prs,
        files_of: new Map(Object.entries(files_of).map(([k, v]) => [Number(k), v])),
        runs,
        now
    });

test('counts_file leaves out lockfiles, docs/ and Markdown', () => {
    assert.equal(counts_file('lib/csv.ts'), true);
    assert.equal(counts_file('app/p/page.tsx'), true);
    assert.equal(counts_file('package-lock.json'), false);
    assert.equal(counts_file('sub/dir/yarn.lock'), false);
    assert.equal(counts_file('docs/PLAN.md'), false);
    assert.equal(counts_file('docs/diagram.svg'), false);
    assert.equal(counts_file('README.md'), false);
    assert.equal(counts_file('lib/NOTES.MD'), false);
    assert.equal(counts_file('src/docs/thing.ts'), true);
});

test('a bug fix sharing a file within 7 days is an escape, with its evidence', () => {
    const out = run({
        prs: [PR, bug_fix(101, day(3))],
        files_of: { 101: ['lib/csv.ts', 'test/csv.test.ts', 'docs/export.md'] }
    });
    assert.deepEqual(out, {
        escaped: 1,
        escaped_by: 101,
        escape_kind: 'fix',
        escape_files: 'lib/csv.ts'
    });
});

test('only shared files that count are overlap: docs and lockfiles are not', () => {
    const out = run({
        prs: [PR, bug_fix(101, day(3))],
        files_of: { 101: ['docs/export.md', 'package-lock.json', 'README.md'] }
    });
    assert.equal(out.escaped, 0);
    assert.equal(out.escaped_by, null);
});

test('a fix touching other files is not an escape', () => {
    const out = run({ prs: [PR, bug_fix(101, day(1))], files_of: { 101: ['lib/other.ts'] } });
    assert.equal(out.escaped, 0);
});

test('the 7-day window: after the merge, up to 7 days on', () => {
    const merged = Date.parse(MERGED);
    assert.equal(in_window(merged, day(7)), true);
    assert.equal(in_window(merged, day(7.01)), false);
    assert.equal(in_window(merged, MERGED), false);
    assert.equal(in_window(merged, day(-1)), false);

    const late = run({ prs: [PR, bug_fix(101, day(8))], files_of: { 101: ['lib/csv.ts'] } });
    assert.equal(late.escaped, 0);
    const before = run({ prs: [PR, bug_fix(99, day(-1))], files_of: { 99: ['lib/csv.ts'] } });
    assert.equal(before.escaped, 0);
});

test('undecided (all null) until 7 days have passed, even with an escape found', () => {
    const prs = [PR, bug_fix(101, day(1))];
    const files_of = { 101: ['lib/csv.ts'] };
    const early = run({ prs, files_of, now: Date.parse(MERGED) + 6 * DAY });
    assert.deepEqual(early, {
        escaped: null,
        escaped_by: null,
        escape_kind: null,
        escape_files: null
    });
    assert.equal(is_decidable(MERGED, Date.parse(MERGED) + 7 * DAY), true);
    assert.equal(is_decidable(MERGED, Date.parse(MERGED) + 7 * DAY - 1), false);
    assert.equal(is_decidable(null), false);
    assert.equal(run({ prs, files_of, pr: { ...PR, merged_at: null } }).escaped, null);
});

test('repair and security PRs count; a plain PR does not', () => {
    assert.equal(fix_kind({ number: 1, head: 'claude/fix-ci-123' }), 'repair');
    // A PR a repair run opened (the run started before the PR)
    const pr2 = { number: 2, head: '2-x', created_at: day(1) };
    const before = day(1 - 1 / 144);
    assert.equal(fix_kind(pr2, [{ agent: 'repair', pr: 2, started_at: before }]), 'repair');
    assert.equal(fix_kind(pr2, [{ agent: 'revise', pr: 2, started_at: before }]), null);
    assert.equal(fix_kind({ number: 3, head: 'security/codeql-77' }), 'security');
    assert.equal(fix_kind({ number: 4, head: '4-feature', closing_labels: ['enhancement'] }), null);

    const out = run({
        prs: [PR, { number: 102, title: 'Fix CI', head: 'claude/fix-ci', merged_at: day(2) }],
        files_of: { 102: ['app/export.ts'] }
    });
    assert.equal(out.escape_kind, 'repair');
    assert.equal(out.escaped_by, 102);
});

test("a later PR's own pre-merge CI repair doesn't make it a follow-up fix", () => {
    // A feature PR sharing a file, opened on day 1, whose CI a repair run fixed before its merge
    const feature = {
        number: 104,
        title: 'Add a feature',
        head: '104-feature',
        created_at: day(1),
        merged_at: day(3),
        closing_labels: ['enhancement']
    };
    const runs = [{ agent: 'repair', pr: 104, started_at: day(2) }];
    assert.equal(fix_kind(feature, runs), null);
    const out = run({ prs: [PR, feature], files_of: { 104: ['app/export.ts'] }, runs });
    assert.equal(out.escaped, 0);
    assert.deepEqual(fix_candidates(PR, [PR, feature], runs), []);
    // Without the PR's opening time to compare with, a repair run doesn't count either
    assert.equal(fix_kind({ ...feature, created_at: undefined }, runs), null);
});

test('Dependabot and deps/* PRs are never follow-up fixes', () => {
    assert.equal(is_excluded_pr({ head: 'dependabot/npm_and_yarn/next-16' }), true);
    assert.equal(is_excluded_pr({ head: 'deps/2026-11', author: 'claude' }), true);
    assert.equal(is_excluded_pr({ head: 'x', author: 'dependabot[bot]' }), true);
    assert.equal(is_excluded_pr({ head: '12-fix', author: 'claude' }), false);

    const prs = [
        PR,
        bug_fix(103, day(1), { head: 'deps/2026-11' }),
        bug_fix(104, day(1), { head: 'dependabot/npm/next', author: 'dependabot[bot]' })
    ];
    const files_of = { 103: ['lib/csv.ts'], 104: ['lib/csv.ts'] };
    assert.equal(run({ prs, files_of }).escaped, 0);
    assert.deepEqual(fix_candidates(PR, prs), []);
});

test('the PR itself and PRs not merged are not follow-ups', () => {
    const prs = [
        { ...PR, closing_labels: ['bug'] },
        bug_fix(105, null, { state: 'OPEN' })
    ];
    assert.equal(run({ prs, files_of: { 100: FILES, 105: ['lib/csv.ts'] } }).escaped, 0);
});

test('follow-ups to a PR that changed only docs are not escapes', () => {
    const out = run({
        files: ['docs/PLAN.md', 'README.md'],
        prs: [PR, bug_fix(101, day(1)), { number: 106, title: `Revert "${PR.title}"`, merged_at: day(1) }],
        files_of: { 101: ['docs/PLAN.md'] }
    });
    assert.equal(out.escaped, 0);
});

test('a revert naming the PR is an escape, without needing shared files', () => {
    assert.equal(is_revert_of({ title: `Revert "${PR.title}"` }, PR), true);
    assert.equal(is_revert_of({ title: 'Revert "Add the export button (#100)"' }, PR), true);
    assert.equal(is_revert_of({ title: 'Revert "something"', head: 'revert-100-90-export' }, PR), true);
    assert.equal(is_revert_of({ title: 'Revert "Add the export button (#1000)"' }, PR), false);
    assert.equal(is_revert_of({ title: 'Revert "Another change"' }, PR), false);
    assert.equal(is_revert_of({ title: `Re-add: ${PR.title}` }, PR), false);

    const out = run({
        prs: [PR, { number: 107, title: `Revert "${PR.title}"`, head: 'revert-100', merged_at: day(4) }]
    });
    assert.deepEqual(out, {
        escaped: 1,
        escaped_by: 107,
        escape_kind: 'revert',
        escape_files: null
    });
});

test('its issue reopened within the window is an escape', () => {
    const reopened = { ...PR, issue: { number: 90, reopened_at: [day(-2), day(5)] } };
    assert.deepEqual(run({ pr: reopened, prs: [reopened] }), {
        escaped: 1,
        escaped_by: null,
        escape_kind: 'reopened',
        escape_files: null
    });
    const before = { ...PR, issue: { number: 90, reopened_at: [day(-2), day(9)] } };
    assert.equal(run({ pr: before, prs: [before] }).escaped, 0);
});

test('the earliest escape wins', () => {
    const reopened = { ...PR, issue: { number: 90, reopened_at: [day(2)] } };
    const out = run({
        pr: reopened,
        prs: [
            reopened,
            bug_fix(110, day(5)),
            { number: 111, title: 'x', head: 'security/codeql-9', merged_at: day(1) }
        ],
        files_of: { 110: ['lib/csv.ts'], 111: ['app/export.ts', 'lib/csv.ts'] }
    });
    assert.equal(out.escape_kind, 'security');
    assert.equal(out.escaped_by, 111);
    assert.equal(out.escape_files, 'app/export.ts, lib/csv.ts');
});

test('fix_candidates lists the fix PRs whose files the collector reads', () => {
    const prs = [
        PR,
        bug_fix(101, day(1)),
        { number: 107, title: `Revert "${PR.title}"`, merged_at: day(2) },
        { number: 108, title: 'Feature', head: '108-feature', merged_at: day(2) },
        bug_fix(109, day(10))
    ];
    assert.deepEqual(fix_candidates(PR, prs), [{ number: 101, kind: 'fix' }]);
    assert.deepEqual(fix_candidates({ ...PR, merged_at: null }, prs), []);
});

// #137: from find_escape to the update of a stored, undecided work item
const UNDECIDED = { _id: 'w1', pr: 100, merged_at: MERGED, escaped: null, escaped_by: null };

test('7 days on with no follow-up, an undecided row gets escaped: 0 written', () => {
    const item = { pr: 100, merged_at: MERGED, ...escape_fields(run({ prs: [PR] })) };
    assert.deepEqual(changed_fields(UNDECIDED, item), { escaped: 0 });
});

test('7 days on after a fix PR, an undecided row gets escaped: 1 and its evidence', () => {
    const escape = run({
        prs: [PR, bug_fix(101, day(3))],
        files_of: { 101: ['lib/csv.ts'] }
    });
    const item = { pr: 100, merged_at: MERGED, ...escape_fields(escape) };
    assert.deepEqual(changed_fields(UNDECIDED, item), {
        escaped: 1,
        escaped_by: 101,
        escape_kind: 'fix',
        escape_files: 'lib/csv.ts'
    });
});

test('before 7 days pass, nothing about the escape is written', () => {
    const escape = run({ prs: [PR], now: Date.parse(MERGED) + 3 * DAY });
    assert.deepEqual(escape_fields(escape), {});
    assert.deepEqual(changed_fields(UNDECIDED, { pr: 100, ...escape_fields(escape) }), {});
});

test('escape_rate: escaped / decided merged items, per day, and the escapes', () => {
    const now = Date.parse('2026-11-28T12:00:00Z');
    const items = [
        { pr: 1, issue: 11, merged_at: '2026-11-18T10:00:00Z', escaped: 1, escaped_by: 5, escape_kind: 'fix', escape_files: 'a.ts, b.ts' },
        { pr: 2, merged_at: '2026-11-18T11:00:00Z', escaped: 0 },
        { pr: 3, merged_at: '2026-11-19T11:00:00Z', escaped: '0' },
        { pr: 4, merged_at: '2026-11-20T11:00:00Z', escaped: 1, escape_kind: 'reopened' },
        { pr: 5, merged_at: '2026-11-26T11:00:00Z', escaped: null }, // not decided yet
        { pr: 6, merged_at: null, escaped: null }, // not merged
        { pr: 7, merged_at: '2026-10-01T11:00:00Z', escaped: 1 } // out of range
    ];
    const r = escape_rate(items, { days: 30, now });
    assert.equal(r.merged, 5);
    assert.equal(r.decided, 4);
    assert.equal(r.escaped, 2);
    assert.equal(r.pending, 1);
    assert.equal(r.waiting, 1);
    assert.equal(r.uncollected, 0);
    assert.equal(r.rate, 0.5);
    assert.equal(r.size, 'day');
    assert.deepEqual(r.buckets[0], { start: '2026-11-18', decided: 2, escaped: 1, rate: 0.5 });
    assert.deepEqual(r.buckets[1], { start: '2026-11-19', decided: 1, escaped: 0, rate: 0 });
    assert.equal(r.buckets.at(-1).start, '2026-11-28');
    assert.equal(r.buckets.at(-1).rate, null);
    assert.deepEqual(r.escapes, [
        { pr: 4, issue: null, merged_at: '2026-11-20T11:00:00Z', kind: 'reopened', by: null, files: [] },
        { pr: 1, issue: 11, merged_at: '2026-11-18T10:00:00Z', kind: 'fix', by: 5, files: ['a.ts', 'b.ts'] }
    ]);

    const all = escape_rate(items, { days: 0, now });
    assert.equal(all.decided, 5);
    assert.equal(all.size, 'week');
    assert.equal(escape_rate([], { days: 7, now }).rate, null);

    // Past its 7 days but not collected yet (before the backfill): not "merged under 7 days ago"
    const old = escape_rate([{ pr: 8, merged_at: '2026-11-01T11:00:00Z', escaped: null }], {
        days: 0,
        now
    });
    assert.equal(old.pending, 1);
    assert.equal(old.waiting, 0);
    assert.equal(old.uncollected, 1);

    // A quiet project's window (#166): the 7 days up to `end`, waiting still judged at `now`
    const moved = escape_rate(items, {
        days: 7,
        now: Date.parse('2026-12-30T12:00:00Z'),
        end: Date.parse('2026-11-21T00:00:00Z') - 1
    });
    assert.equal(moved.merged, 4);
    assert.equal(moved.decided, 4);
    assert.equal(moved.buckets.at(-1).start, '2026-11-20');
    assert.equal(moved.waiting, 0);
});
