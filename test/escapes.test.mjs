import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    counts_file,
    counts_lines,
    ESCAPE_RULE,
    escape_rate,
    find_escape,
    fix_candidates,
    fix_kind,
    in_window,
    is_decidable,
    is_excluded_pr,
    is_revert_of,
    is_test_path,
    lines_note,
    names_pr,
    NOTE_MAX,
    patch_lines,
    redecided_fields,
    rewritten_lines,
    significant_line,
    stale_decisions
} from '../lib/escapes.mjs';
import { changed_fields, escape_fields } from '../lib/collect.mjs';

const DAY = 24 * 3600 * 1000;
const MERGED = '2026-11-10T12:00:00Z';
const AFTER_WINDOW = Date.parse(MERGED) + 8 * DAY;
const REPO = 'stevehetzl/invokedb';

const PR = {
    number: 100,
    title: 'Add the export button',
    head: '90-export',
    merged_at: MERGED,
    issue: { number: 90, reopened_at: [] }
};

/** A GitHub patch (one hunk) removing and adding the given lines around a context line. */
const diff = ({ removed = [], added = [] }) =>
    ['@@ -1,3 +1,4 @@', ' // context', ...removed.map(l => `-${l}`), ...added.map(l => `+${l}`)].join(
        '\n'
    );

const EXPORT_LINE = 'export function export_csv(rows) {';
const CSV_LINE = 'export const to_line = r => r.join(SEPARATOR);';
const TEST_LINE = "assert.equal(to_line(['a', 'b']), 'a,b');";
const SMOKE_LINE = "await check('GET /export', 200);";

/** The agent PR's files, with patches as `GET /pulls/{n}/files` gives them. */
const FILES = [
    { filename: 'app/export.ts', patch: diff({ added: [EXPORT_LINE, '    return rows.map(to_line);', '}'] }) },
    { filename: 'lib/csv.ts', patch: diff({ added: ["const SEPARATOR = ',';", CSV_LINE]}) },
    { filename: 'test/csv.test.ts', patch: diff({ added: [TEST_LINE] }) },
    { filename: 'scripts/api-smoke.mjs', patch: diff({ added: [SMOKE_LINE] }) },
    { filename: 'docs/export.md', patch: diff({ added: ['The export button writes a CSV file.'] }) },
    { filename: 'package-lock.json' }
];

/** A follow-up's change to `filename` that only removes `removed` (and adds a fixed line). */
const change = (filename, removed, extra = {}) => ({
    filename,
    patch: diff({ removed, added: ['// fixed: something else entirely'] }),
    ...extra
});
/** A follow-up's change to an unrelated part of `filename`. */
const unrelated = filename => change(filename, ['const unrelated_thing = compute(other);']);

const day = n => new Date(Date.parse(MERGED) + n * DAY).toISOString();
const bug_fix = (number, merged_at, extra = {}) => ({
    number,
    title: 'Fix the export',
    body: '',
    head: `${number}-fix-export`,
    author: 'claude',
    merged_at,
    closing_labels: ['bug'],
    closing_bodies: [],
    ...extra
});

const run = ({ prs, files_of = {}, pr = PR, files = FILES, runs = [], now = AFTER_WINDOW }) =>
    find_escape({
        pr,
        files,
        prs,
        files_of: new Map(Object.entries(files_of).map(([k, v]) => [Number(k), v])),
        runs,
        repo: REPO,
        now
    });

const NO_ESCAPE = {
    escaped: 0,
    escaped_by: null,
    escape_kind: null,
    escape_files: null,
    escape_note: null,
    escape_rule: ESCAPE_RULE
};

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

test('test files and smoke scripts do not count for the line rule', () => {
    for (const path of [
        'test/csv.test.ts',
        'tests/e2e/a.ts',
        'src/__tests__/x.js',
        'lib/csv.test.mjs',
        'app/page.spec.tsx',
        'scripts/api-smoke.mjs',
        'packages/api/scripts/smoke-test.sh'
    ]) {
        assert.equal(is_test_path(path), true, path);
        assert.equal(counts_lines(path), false, path);
    }
    for (const path of ['lib/csv.ts', 'scripts/collect.mjs', 'src/latest/x.ts', 'lib/testing.ts']) {
        assert.equal(is_test_path(path), false, path);
        assert.equal(counts_lines(path), true, path);
    }
    assert.equal(counts_lines('docs/a.ts'), false);
});

test('significant_line: trimmed, and not blank, punctuation only or short', () => {
    assert.equal(significant_line('    return rows.map(to_line);  '), 'return rows.map(to_line);');
    assert.equal(significant_line(''), null);
    assert.equal(significant_line('   '), null);
    assert.equal(significant_line('});'), null);
    assert.equal(significant_line('  ]),  '), null);
    assert.equal(significant_line('} else {'), null); // 6 non-space characters
    assert.equal(significant_line('return x;'), 'return x;');
});

test('patch_lines reads the added or removed lines of a patch', () => {
    const patch = ['@@ -1,2 +1,2 @@', ' const keep = 1;', '-const old_value = 1;', '+const new_value = 2;', '+}'].join('\n');
    assert.deepEqual([...patch_lines(patch, '+')], ['const new_value = 2;']);
    assert.deepEqual([...patch_lines(patch, '-')], ['const old_value = 1;']);
    assert.deepEqual([...patch_lines(null, '-')], []);
});

test('a fix PR that only shares a file is not an escape any more', () => {
    const out = run({
        prs: [PR, bug_fix(101, day(3))],
        files_of: { 101: [unrelated('lib/csv.ts'), unrelated('app/export.ts')] }
    });
    assert.deepEqual(out, NO_ESCAPE);
});

test('a fix that changes a line the PR added is an escape, with the lines as evidence', () => {
    const out = run({
        prs: [PR, bug_fix(101, day(3))],
        files_of: { 101: [change('lib/csv.ts', [`  ${CSV_LINE}`]), unrelated('app/export.ts')] }
    });
    assert.deepEqual(out, {
        escaped: 1,
        escaped_by: 101,
        escape_kind: 'fix',
        escape_files: 'lib/csv.ts',
        escape_note: '`' + CSV_LINE + '`',
        escape_rule: ESCAPE_RULE
    });
});

test('a line rewritten in another file does not match, but one in the renamed file does', () => {
    const elsewhere = run({
        prs: [PR, bug_fix(101, day(3))],
        files_of: { 101: [change('lib/other.ts', [CSV_LINE])] }
    });
    assert.equal(elsewhere.escaped, 0);
    const renamed = run({
        prs: [PR, bug_fix(101, day(3))],
        files_of: { 101: [change('lib/csv/line.ts', [CSV_LINE], { previous_filename: 'lib/csv.ts' })] }
    });
    assert.equal(renamed.escaped, 1);
    assert.equal(renamed.escape_files, 'lib/csv.ts');
});

test('short and punctuation-only lines the PR added do not match', () => {
    const out = run({
        prs: [PR, bug_fix(101, day(3))],
        files_of: { 101: [change('app/export.ts', ['}', '', '    });'])] }
    });
    assert.equal(out.escaped, 0);
});

test('a test file or smoke script rewritten alone is not an escape', () => {
    const out = run({
        prs: [PR, bug_fix(101, day(3))],
        files_of: {
            101: [change('test/csv.test.ts', [TEST_LINE]), change('scripts/api-smoke.mjs', [SMOKE_LINE])]
        }
    });
    assert.deepEqual(out, NO_ESCAPE);
    // Nor docs and lockfiles
    const docs = run({
        prs: [PR, bug_fix(101, day(3))],
        files_of: { 101: [change('docs/export.md', ['The export button writes a CSV file.'])] }
    });
    assert.equal(docs.escaped, 0);
});

test('a file without a patch (too large) matches nothing, on either side', () => {
    const theirs = run({
        prs: [PR, bug_fix(101, day(3))],
        files_of: { 101: [{ filename: 'lib/csv.ts' }] }
    });
    assert.equal(theirs.escaped, 0);
    const own = run({
        files: FILES.map(f => ({ filename: f.filename })),
        prs: [PR, bug_fix(101, day(3))],
        files_of: { 101: [change('lib/csv.ts', [CSV_LINE])] }
    });
    assert.equal(own.escaped, 0);
    // Names only, as the files once were: no patches at all
    assert.equal(
        run({
            files: ['lib/csv.ts'],
            prs: [PR, bug_fix(101, day(3))],
            files_of: { 101: ['lib/csv.ts'] }
        }).escaped,
        0
    );
});

test('rewritten_lines lists every matched file and line', () => {
    const hit = rewritten_lines(FILES, [
        change('lib/csv.ts', [CSV_LINE]),
        change('app/export.ts', [EXPORT_LINE]),
        change('test/csv.test.ts', [TEST_LINE])
    ]);
    assert.deepEqual(hit, { files: ['app/export.ts', 'lib/csv.ts'], lines: [CSV_LINE, EXPORT_LINE] });
});

test('lines_note quotes the lines and is cut to NOTE_MAX', () => {
    assert.equal(lines_note(['a = 1;', 'b = 2;']), '`a = 1;` · `b = 2;`');
    const long = lines_note(Array.from({ length: 20 }, (_, i) => `const value_${i} = compute(${i});`));
    assert.equal(long.length, NOTE_MAX);
    assert.ok(long.endsWith('…'));
});

test('a fix naming the PR in its body is an escape, even without a line rewritten', () => {
    const out = run({
        prs: [PR, bug_fix(101, day(3), { body: 'The export from #100 broke the header row.' })],
        files_of: { 101: [unrelated('lib/csv.ts'), unrelated('lib/other.ts')] }
    });
    assert.deepEqual(out, {
        escaped: 1,
        escaped_by: 101,
        escape_kind: 'fix',
        escape_files: 'lib/csv.ts',
        escape_note: 'named',
        escape_rule: ESCAPE_RULE
    });
});

test("a fix whose closing issue names the PR's issue is an escape", () => {
    const fix = bug_fix(101, day(3), { closing_bodies: ['Since #90 the CSV has no header.'] });
    const out = run({ prs: [PR, fix], files_of: { 101: [unrelated('lib/other.ts')] } });
    assert.equal(out.escaped, 1);
    assert.equal(out.escape_note, 'named');
    assert.equal(out.escape_files, null);
});

test('names_pr: #n, repo#n and URLs of the PR or its issue, not other numbers or repos', () => {
    const named = text => names_pr({ title: 'Fix', body: text }, PR, REPO);
    assert.equal(named('Follow-up to #100'), true);
    assert.equal(named('(#100)'), true);
    assert.equal(named('Reopens the work of #90.'), true);
    assert.equal(named(`See ${REPO}#100`), true);
    assert.equal(named(`https://github.com/${REPO}/pull/100#discussion_r1`), true);
    assert.equal(named(`https://github.com/${REPO}/issues/90`), true);
    assert.equal(named('Fixes #1000'), false);
    assert.equal(named('Fixes #10'), false);
    assert.equal(named('other/repo#100'), false);
    assert.equal(named('https://github.com/other/repo/pull/100'), false);
    assert.equal(named('&#100; an HTML entity'), false);
    assert.equal(named(''), false);
    assert.equal(names_pr({ title: 'Fix the bug from #100' }, PR), true);
    assert.equal(names_pr({ closing_bodies: ['Broken since #90'] }, { ...PR, issue: null }), false);
});

test('the 7-day window: after the merge, up to 7 days on', () => {
    const merged = Date.parse(MERGED);
    assert.equal(in_window(merged, day(7)), true);
    assert.equal(in_window(merged, day(7.01)), false);
    assert.equal(in_window(merged, MERGED), false);
    assert.equal(in_window(merged, day(-1)), false);

    const files_of = n => ({ [n]: [change('lib/csv.ts', [CSV_LINE])] });
    assert.equal(run({ prs: [PR, bug_fix(101, day(8))], files_of: files_of(101) }).escaped, 0);
    assert.equal(run({ prs: [PR, bug_fix(99, day(-1))], files_of: files_of(99) }).escaped, 0);
});

test('undecided (all null) until 7 days have passed, even with an escape found', () => {
    const prs = [PR, bug_fix(101, day(1))];
    const files_of = { 101: [change('lib/csv.ts', [CSV_LINE])] };
    const early = run({ prs, files_of, now: Date.parse(MERGED) + 6 * DAY });
    assert.deepEqual(early, {
        escaped: null,
        escaped_by: null,
        escape_kind: null,
        escape_files: null,
        escape_note: null,
        escape_rule: null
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
        files_of: { 102: [change('app/export.ts', [EXPORT_LINE])] }
    });
    assert.equal(out.escape_kind, 'repair');
    assert.equal(out.escaped_by, 102);

    // A plain PR rewriting the line, or naming the PR, is not a fix
    const plain = { number: 103, title: 'Refactor #100', head: '103-refactor', merged_at: day(2) };
    assert.equal(run({ prs: [PR, plain], files_of: { 103: [change('lib/csv.ts', [CSV_LINE])] } }).escaped, 0);
});

test("a later PR's own pre-merge CI repair doesn't make it a follow-up fix", () => {
    // A feature PR rewriting a line, opened on day 1, whose CI a repair run fixed before its merge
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
    const out = run({ prs: [PR, feature], files_of: { 104: [change('app/export.ts', [EXPORT_LINE])] }, runs });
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
        bug_fix(103, day(1), { head: 'deps/2026-11', body: 'After #100' }),
        bug_fix(104, day(1), { head: 'dependabot/npm/next', author: 'dependabot[bot]' })
    ];
    const files_of = { 103: [change('lib/csv.ts', [CSV_LINE])], 104: [change('lib/csv.ts', [CSV_LINE])] };
    assert.equal(run({ prs, files_of }).escaped, 0);
    assert.deepEqual(fix_candidates(PR, prs), []);
});

test('the PR itself and PRs not merged are not follow-ups', () => {
    const prs = [
        { ...PR, closing_labels: ['bug'], body: '#100' },
        bug_fix(105, null, { state: 'OPEN', body: 'After #100' })
    ];
    assert.equal(run({ prs, files_of: { 100: FILES, 105: [change('lib/csv.ts', [CSV_LINE])] } }).escaped, 0);
});

test('follow-ups to a PR that changed only docs are not escapes', () => {
    const out = run({
        files: ['docs/PLAN.md', 'README.md'],
        prs: [
            PR,
            bug_fix(101, day(1), { body: 'Fixes what #100 wrote' }),
            { number: 106, title: `Revert "${PR.title}"`, merged_at: day(1) }
        ],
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
        escape_files: null,
        escape_note: null,
        escape_rule: ESCAPE_RULE
    });
});

test('its issue reopened within the window is an escape', () => {
    const reopened = { ...PR, issue: { number: 90, reopened_at: [day(-2), day(5)] } };
    assert.deepEqual(run({ pr: reopened, prs: [reopened] }), {
        escaped: 1,
        escaped_by: null,
        escape_kind: 'reopened',
        escape_files: null,
        escape_note: null,
        escape_rule: ESCAPE_RULE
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
            bug_fix(110, day(5), { body: 'After #100' }),
            { number: 111, title: 'x', head: 'security/codeql-9', merged_at: day(1) }
        ],
        files_of: {
            110: [unrelated('lib/csv.ts')],
            111: [change('app/export.ts', [EXPORT_LINE]), change('lib/csv.ts', [CSV_LINE])]
        }
    });
    assert.equal(out.escape_kind, 'security');
    assert.equal(out.escaped_by, 111);
    assert.equal(out.escape_files, 'app/export.ts, lib/csv.ts');
    assert.equal(out.escape_note, '`' + EXPORT_LINE + '` · `' + CSV_LINE + '`');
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

test('7 days on with no follow-up, an undecided row gets escaped: 0 written, with the rule', () => {
    const item = { pr: 100, merged_at: MERGED, ...escape_fields(run({ prs: [PR] })) };
    assert.deepEqual(changed_fields(UNDECIDED, item), { escaped: 0, escape_rule: ESCAPE_RULE });
});

test('7 days on after a fix PR, an undecided row gets escaped: 1 and its evidence', () => {
    const escape = run({
        prs: [PR, bug_fix(101, day(3))],
        files_of: { 101: [change('lib/csv.ts', [CSV_LINE])] }
    });
    const item = { pr: 100, merged_at: MERGED, ...escape_fields(escape) };
    assert.deepEqual(changed_fields(UNDECIDED, item), {
        escaped: 1,
        escaped_by: 101,
        escape_kind: 'fix',
        escape_files: 'lib/csv.ts',
        escape_note: '`' + CSV_LINE + '`',
        escape_rule: ESCAPE_RULE
    });
});

test('before 7 days pass, nothing about the escape is written', () => {
    const escape = run({ prs: [PR], now: Date.parse(MERGED) + 3 * DAY });
    assert.deepEqual(escape_fields(escape), {});
    assert.deepEqual(changed_fields(UNDECIDED, { pr: 100, ...escape_fields(escape) }), {});
});

test('stale_decisions: decided rows under an older rule (or none), newest merge first', () => {
    const rows = [
        { pr: 1, merged_at: '2026-11-01T10:00:00.000Z', escaped: 1 },
        { pr: 2, merged_at: '2026-11-03T10:00:00.000Z', escaped: 0, escape_rule: 'v1' },
        { pr: 3, merged_at: '2026-11-05T10:00:00.000Z', escaped: 0, escape_rule: ESCAPE_RULE },
        { pr: 4, merged_at: '2026-11-07T10:00:00.000Z', escaped: null },
        { pr: 5, merged_at: '2026-11-02T10:00:00.000Z', escaped: '1', escape_rule: '' },
        { pr: 6, merged_at: null, escaped: 0 }
    ];
    assert.deepEqual(stale_decisions(rows, 10), [2, 5, 1]);
    assert.deepEqual(stale_decisions(rows, 2), [2, 5]);
});

test('redecided_fields clears what the old decision left', () => {
    assert.deepEqual(redecided_fields(escape_fields(run({ prs: [PR] }))), {
        escaped: 0,
        escaped_by: 0,
        escape_kind: '',
        escape_files: '',
        escape_note: '',
        escape_rule: ESCAPE_RULE
    });
    const old = { pr: 100, escaped: 1, escaped_by: 285, escape_kind: 'fix', escape_files: 'scripts/api-smoke.mjs' };
    const item = { pr: 100, ...redecided_fields(escape_fields(run({ prs: [PR] }))) };
    assert.deepEqual(changed_fields(old, item), {
        escaped: 0,
        escaped_by: 0,
        escape_kind: '',
        escape_files: '',
        escape_note: '',
        escape_rule: ESCAPE_RULE
    });
});

test('escape_rate: escaped / decided merged items, per day, and the escapes', () => {
    const now = Date.parse('2026-11-28T12:00:00Z');
    const v2 = { escape_rule: ESCAPE_RULE };
    const items = [
        { pr: 1, issue: 11, merged_at: '2026-11-18T10:00:00Z', escaped: 1, escaped_by: 5, escape_kind: 'fix', escape_files: 'a.ts, b.ts', escape_note: 'named', ...v2 },
        { pr: 2, merged_at: '2026-11-18T11:00:00Z', escaped: 0, ...v2 },
        { pr: 3, merged_at: '2026-11-19T11:00:00Z', escaped: '0' },
        { pr: 4, merged_at: '2026-11-20T11:00:00Z', escaped: 1, escaped_by: 0, escape_kind: 'reopened', ...v2 },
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
    assert.equal(r.stale, 1); // pr 3, decided under the old rule
    assert.equal(r.size, 'day');
    assert.deepEqual(r.buckets[0], { start: '2026-11-18', decided: 2, escaped: 1, rate: 0.5 });
    assert.deepEqual(r.buckets[1], { start: '2026-11-19', decided: 1, escaped: 0, rate: 0 });
    assert.equal(r.buckets.at(-1).start, '2026-11-28');
    assert.equal(r.buckets.at(-1).rate, null);
    assert.deepEqual(r.escapes, [
        { pr: 4, issue: null, merged_at: '2026-11-20T11:00:00Z', kind: 'reopened', by: null, files: [], note: null, stale: false },
        { pr: 1, issue: 11, merged_at: '2026-11-18T10:00:00Z', kind: 'fix', by: 5, files: ['a.ts', 'b.ts'], note: 'named', stale: false }
    ]);

    const all = escape_rate(items, { days: 0, now });
    assert.equal(all.decided, 5);
    assert.equal(all.stale, 2);
    assert.equal(all.escapes.at(-1).stale, true);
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
