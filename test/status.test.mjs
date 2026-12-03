import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ago, format_status, item_line, parse_args, STALE_MS, status_view } from '../lib/status.mjs';

const NOW = Date.parse('2026-11-29T12:00:00Z');

let n = 0;
const item = (o = {}) => ({
    item_id: `I_${++n}`,
    board: 2,
    board_title: 'agent-console',
    position: n,
    kind: 'issue',
    repo: 'stevehetzl/agent-console',
    number: n,
    title: `Item ${n}`,
    url: null,
    state: 'open',
    status: 'Todo',
    labels: null,
    updated_at: '2026-11-29T10:00:00.000Z',
    closed_at: null,
    ...o
});

test('parse_args reads --board, --all, --json and refuses the rest', () => {
    assert.deepEqual(parse_args([]), { board: null, all: false, json: false, help: false });
    assert.deepEqual(parse_args(['--board', '3', '--all', '--json']), {
        board: 3,
        all: true,
        json: true,
        help: false
    });
    assert.equal(parse_args(['--board=4']).board, 4);
    assert.match(parse_args(['--board']).error, /--board needs/);
    assert.match(parse_args(['--board', 'x']).error, /--board needs/);
    assert.match(parse_args(['--nope']).error, /unknown option --nope/);
});

test('ago is short', () => {
    assert.equal(ago(40_000), '40s ago');
    assert.equal(ago(-5), '0s ago');
    assert.equal(ago(5 * 60_000), '5 min ago');
    assert.equal(ago(2 * 3600_000), '2 h ago');
    assert.equal(ago(2 * 3600_000 + 5 * 60_000), '2 h 5 min ago');
    assert.equal(ago(3 * 86400_000), '3 d ago');
});

test('status_view groups as Work does and marks queued Todo items', () => {
    const rows = [
        item({ title: 'Ask me', labels: 'needs-owner' }),
        item({ title: 'Doing', status: 'In Progress' }),
        item({ title: 'Stuck and doing', status: 'In Progress', labels: 'agent-stuck' }),
        ...Array.from({ length: 7 }, (_, i) => item({ title: `Todo ${i}`, labels: i === 0 ? 'agent, bug' : null })),
        item({ title: 'Shipped', state: 'closed', closed_at: '2026-11-28T00:00:00.000Z' }),
        item({ title: 'Someday', status: 'Backlog' }),
        item({ title: 'Someday too', status: 'Backlog' }),
        item({ board: 3, board_title: 'invokedb', repo: 'stevehetzl/invokedb', title: 'Other' }),
        item({
            board: null,
            board_title: null,
            kind: 'pr',
            title: 'Held PR',
            labels: 'hold, review-ok'
        })
    ];
    const s = status_view(rows, { fetched_at: NOW - 40_000 }, { now: NOW });
    assert.equal(s.age_ms, 40_000);
    assert.equal(s.stale, false);
    assert.deepEqual(
        s.needs_you.map(i => i.title),
        ['Held PR', 'Ask me', 'Stuck and doing']
    );
    assert.equal(s.needs_you[0].owner_pr_state, 'Ready to merge');
    assert.deepEqual(s.in_progress.map(i => i.title), ['Doing']);
    assert.deepEqual(
        s.todo.map(b => [b.board, b.count, b.queued, b.items.length, b.hidden, b.backlog]),
        [
            [2, 7, 1, 5, 2, 2],
            [3, 1, 0, 1, 0, 0]
        ]
    );
    // Backlog items are counted, not listed among the Todo ones
    assert.ok(!s.todo[0].items.some(i => i.title.startsWith('Someday')));
    assert.equal(s.todo[0].items[0].queued, true);
    assert.deepEqual(s.todo[0].items[0].labels, ['agent', 'bug']);

    const every = status_view(rows, { fetched_at: NOW }, { now: NOW, all: true });
    assert.equal(every.todo[0].items.length, 7);
    assert.equal(every.todo[0].hidden, 0);

    const one = status_view(rows, { fetched_at: NOW }, { now: NOW, board: 3 });
    assert.deepEqual(one.todo.map(b => b.board), [3]);
    assert.deepEqual(one.needs_you.map(i => i.title), []);
    assert.deepEqual(one.boards.map(b => b.board), [2, 3]);
});

test('status_view: a held PR with conflicts says so and isn\'t first (#175)', () => {
    const rows = [
        item({ title: 'Ask me', labels: 'you', updated_at: '2026-11-29T11:00:00.000Z' }),
        item({ kind: 'pr', title: 'Held PR', labels: 'hold, review-ok', updated_at: '2026-11-29T10:00:00.000Z' })
    ];
    const held = rows[1];
    const live = {
        prs: { [held.repo]: { [held.number]: { labels: ['hold', 'review-ok'], ci: 'success', mergeable: 'conflicting' } } }
    };
    const s = status_view(rows, { fetched_at: NOW }, { now: NOW, live });
    assert.deepEqual(s.needs_you.map(i => [i.title, i.owner_pr_state]), [
        ['Ask me', null],
        ['Held PR', 'Conflicts']
    ]);
    // without the live copy (or with the state unknown), as before
    const before = status_view(rows, { fetched_at: NOW }, { now: NOW });
    assert.deepEqual(before.needs_you.map(i => [i.title, i.owner_pr_state]), [
        ['Held PR', 'Ready to merge'],
        ['Ask me', null]
    ]);
});

test('status_view is stale past 10 min or without a copy', () => {
    assert.equal(status_view([], { fetched_at: NOW - STALE_MS - 1 }, { now: NOW }).stale, true);
    assert.equal(status_view([], null, { now: NOW }).stale, true);
    assert.equal(status_view([], null, { now: NOW }).age_ms, null);
});

test('item_line is repo#number title [labels] — state', () => {
    const [i] = status_view([item({ number: 83, title: 'npm run status', labels: 'agent' })], null, {
        now: NOW
    }).todo[0].items;
    assert.equal(item_line(i), 'stevehetzl/agent-console#83 npm run status [agent]');
    assert.equal(
        item_line({ ref: 'o/r#1', title: 'PR', labels: [], owner_pr_state: 'In review' }),
        'o/r#1 PR — In review'
    );
    assert.equal(item_line({ ref: 'draft', title: 'Idea', labels: [], owner_pr_state: null }), 'draft Idea');
});

test('format_status prints the age, the warning and each section', () => {
    const rows = [
        item({ number: 1, title: 'Ask me', labels: 'you' }),
        item({ number: 2, title: 'Doing', status: 'In Progress' }),
        item({ number: 3, title: 'Next', labels: 'agent' }),
        item({ number: 4, title: 'Later' }),
        item({ number: 5, title: 'Someday', status: 'Backlog' })
    ];
    const text = format_status(status_view(rows, { fetched_at: NOW - 40_000 }, { now: NOW, todo_shown: 1 }));
    assert.match(text, /^Boards as of 40s ago \(2026-11-29T11:59:20\.000Z\)/);
    assert.doesNotMatch(text, /Warning/);
    assert.match(text, /Needs you \(1\)\n {2}stevehetzl\/agent-console#1 Ask me \[you\]/);
    assert.match(text, /In Progress \(1\)\n {2}stevehetzl\/agent-console#2 Doing/);
    assert.match(
        text,
        /Todo · agent-console \(board 2: 2, 1 queued\)\n {2}stevehetzl\/agent-console#3 Next \[agent\] {2}\(queued\)\n {2}… 1 more \(--all\)\n {2}Backlog: 1/
    );
    assert.doesNotMatch(text, /Someday/);

    const old = format_status(status_view(rows, { fetched_at: NOW - 3600_000, error: 'HTTP 502' }, { now: NOW }));
    assert.match(old, /Warning: the copy is over 10 min old; the pinger may be down\./);
    assert.match(old, /Last refresh failed: HTTP 502/);

    assert.match(format_status(status_view([], null, { now: NOW })), /^No copy of the boards yet/);
    assert.match(
        format_status(status_view(rows, { fetched_at: NOW }, { now: NOW, board: 9 })),
        /No board 9 in the copy\. Boards: 2 \(agent-console\)\./
    );
});
