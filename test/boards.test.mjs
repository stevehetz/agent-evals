import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    board_item_row,
    board_summaries,
    board_url,
    can_replace,
    column_of,
    copy_state,
    diff_rows,
    home_boards,
    LOCK_MS,
    may_refresh,
    REFRESH_AFTER_MS,
    WAIT_AFTER_MS,
    label_badges,
    label_tone,
    linked_pr,
    needs_owner_pr_row,
    needs_you,
    order_needs_you,
    owner_pr_state,
    page_of,
    pr_of,
    QUIET_DONE_SHOWN,
    relative_time,
    short_repo,
    work_groups,
    work_view
} from '../lib/boards.mjs';

const BOARD = { number: 2, title: 'agent-console' };
const NOW = Date.parse('2026-11-29T12:00:00Z');

function issue_node(over = {}) {
    return {
        id: 'PVTI_1',
        updatedAt: '2026-11-28T10:00:00Z',
        fieldValueByName: { name: 'Todo' },
        content: {
            __typename: 'Issue',
            number: 11,
            title: 'Add projects',
            state: 'OPEN',
            url: 'https://github.com/stevehetzl/agent-console/issues/11',
            closedAt: null,
            updatedAt: '2026-11-28T09:00:00Z',
            repository: { nameWithOwner: 'stevehetzl/agent-console' },
            labels: { nodes: [{ name: 'enhancement' }, { name: 'agent' }] },
            assignees: { nodes: [{ login: 'stevehetzl' }] },
            closedByPullRequestsReferences: { nodes: [] },
            ...over
        }
    };
}

/** A row as the collector would store it, with the fields a test cares about. */
function row(over = {}) {
    return {
        item_id: 'PVTI_x',
        board: 2,
        board_title: 'agent-console',
        position: 0,
        kind: 'issue',
        repo: 'stevehetzl/agent-console',
        number: 1,
        title: 'An issue',
        url: 'https://github.com/stevehetzl/agent-console/issues/1',
        state: 'open',
        status: 'Todo',
        labels: null,
        assignees: null,
        pr: null,
        pr_state: null,
        updated_at: '2026-11-28T10:00:00Z',
        closed_at: null,
        ...over
    };
}

test('board_item_row turns an issue on a board into a row', () => {
    const r = board_item_row(BOARD, issue_node(), 3);
    assert.deepEqual(r, {
        item_id: 'PVTI_1',
        board: 2,
        board_title: 'agent-console',
        position: 3,
        kind: 'issue',
        repo: 'stevehetzl/agent-console',
        number: 11,
        title: 'Add projects',
        url: 'https://github.com/stevehetzl/agent-console/issues/11',
        state: 'open',
        status: 'Todo',
        labels: 'enhancement, agent',
        assignees: 'stevehetzl',
        pr: null,
        pr_state: null,
        updated_at: '2026-11-28T10:00:00Z',
        closed_at: null
    });
});

test('board_item_row keeps the linked PR, closed state, PRs and draft issues', () => {
    const closed = board_item_row(
        BOARD,
        issue_node({
            state: 'CLOSED',
            closedAt: '2026-11-28T13:42:26Z',
            closedByPullRequestsReferences: { nodes: [{ number: 12, state: 'MERGED' }] }
        }),
        0
    );
    assert.equal(closed.state, 'closed');
    assert.equal(closed.closed_at, '2026-11-28T13:42:26Z');
    assert.deepEqual([closed.pr, closed.pr_state], [12, 'merged']);

    const pr = board_item_row(
        BOARD,
        { id: 'PVTI_2', content: { __typename: 'PullRequest', number: 5, title: 'A PR', state: 'MERGED' } },
        1
    );
    assert.deepEqual([pr.kind, pr.state, pr.pr, pr.labels], ['pr', 'merged', null, null]);

    const draft = board_item_row(
        BOARD,
        { id: 'PVTI_3', fieldValueByName: null, content: { __typename: 'DraftIssue', title: 'Idea' } },
        2
    );
    assert.deepEqual(
        [draft.kind, draft.state, draft.number, draft.repo, draft.status, draft.title],
        ['draft', 'open', null, null, null, 'Idea']
    );
});

test('linked_pr prefers an open PR, then a merged one', () => {
    assert.equal(linked_pr([]), null);
    assert.equal(linked_pr(undefined), null);
    assert.equal(
        linked_pr([
            { number: 1, state: 'CLOSED' },
            { number: 2, state: 'MERGED' },
            { number: 3, state: 'OPEN' }
        ]).number,
        3
    );
    assert.equal(
        linked_pr([
            { number: 1, state: 'CLOSED' },
            { number: 2, state: 'MERGED' }
        ]).number,
        2
    );
    assert.equal(linked_pr([{ number: 1, state: 'CLOSED' }]).number, 1);
});

test('needs_owner_pr_row has no board and a stable id', () => {
    const r = needs_owner_pr_row({
        number: 430,
        title: 'Say /db',
        url: 'https://github.com/stevehetzl/invokedb/pull/430',
        updatedAt: '2026-11-29T11:38:40Z',
        repository: { nameWithOwner: 'stevehetzl/invokedb' },
        labels: { nodes: [{ name: 'review-ok' }, { name: 'needs-owner' }] }
    });
    assert.equal(r.item_id, 'pr:stevehetzl/invokedb#430');
    assert.equal(r.board, null);
    assert.equal(r.kind, 'pr');
    assert.equal(r.labels, 'review-ok, needs-owner');
    assert.ok(needs_you(r));
});

test('column_of: closed is Done whatever the Status; Status decides the rest', () => {
    assert.equal(column_of(row({ state: 'closed', status: 'Todo' })), 'done');
    assert.equal(column_of(row({ state: 'merged', status: null })), 'done');
    assert.equal(column_of(row({ status: 'Done' })), 'done');
    assert.equal(column_of(row({ status: 'In Progress' })), 'in_progress');
    assert.equal(column_of(row({ status: 'In review' })), 'in_progress');
    assert.equal(column_of(row({ status: 'Todo' })), 'todo');
    assert.equal(column_of(row({ status: 'Backlog' })), 'backlog');
    assert.equal(column_of(row({ status: 'backlog' })), 'backlog');
    assert.equal(column_of(row({ status: '🧊 Backlog' })), 'backlog');
    // A closed or merged Backlog item is Done
    assert.equal(column_of(row({ state: 'closed', status: 'Backlog' })), 'done');
    assert.equal(column_of(row({ state: 'merged', status: 'Backlog' })), 'done');
    assert.equal(column_of(row({ status: null })), 'todo');
});

test('needs_you: an open item with needs-owner, agent-stuck or you', () => {
    assert.ok(needs_you(row({ labels: 'agent, agent-stuck' })));
    assert.ok(needs_you(row({ labels: 'you' })));
    assert.ok(needs_you(row({ labels: 'needs-owner' })));
    assert.ok(!needs_you(row({ labels: 'agent, review-ok' })));
    assert.ok(!needs_you(row({ labels: null })));
    assert.ok(!needs_you(row({ labels: 'you', state: 'closed' })));
    // A label is a whole name, not a part of one
    assert.ok(!needs_you(row({ labels: 'young' })));
});

test('needs_you: Backlog outranks you, not needs-owner or agent-stuck (#160)', () => {
    assert.ok(!needs_you(row({ status: 'Backlog', labels: 'you' })));
    assert.ok(!needs_you(row({ status: 'Backlog', labels: 'agent, you' })));
    assert.ok(needs_you(row({ status: 'Backlog', labels: 'you, needs-owner' })));
    assert.ok(needs_you(row({ status: 'Backlog', labels: 'agent-stuck' })));
    assert.ok(needs_you(row({ status: 'Todo', labels: 'you' })));
    assert.ok(needs_you(row({ kind: 'pr', status: 'Backlog', labels: 'hold' })));
});

test('needs_you: an open PR labelled hold (#65), but not a held issue', () => {
    assert.ok(needs_you(row({ kind: 'pr', labels: 'hold, review-ok' })));
    assert.ok(needs_you(row({ kind: 'pr', labels: 'needs-owner' })));
    assert.ok(!needs_you(row({ kind: 'pr', labels: 'hold', state: 'merged' })));
    assert.ok(!needs_you(row({ labels: 'hold' })));
});

const owner_pr = (labels, over = {}) => row({ kind: 'pr', number: 64, labels, ...over });
const key_of = (r, o) => owner_pr_state(r, o)?.key ?? null;

test('owner_pr_state: a hold PR with review-ok and passing checks is Ready to merge', () => {
    const s = owner_pr_state(owner_pr('hold, review-ok'), { ci: 'success' });
    assert.deepEqual(s, { key: 'ready', label: 'Ready to merge', tone: 'good' });
    // CI unknown (no live data) counts as passed, as in the pipeline stage
    assert.equal(key_of(owner_pr('needs-owner, review-ok')), 'ready');
});

test('owner_pr_state: In review while the review or CI is still running', () => {
    const s = owner_pr_state(owner_pr('hold'), { ci: 'success' });
    assert.deepEqual(s, { key: 'in_review', label: 'In review', tone: 'running' });
    assert.equal(key_of(owner_pr('needs-owner')), 'in_review');
    assert.equal(key_of(owner_pr('hold, review-ok'), { ci: 'pending' }), 'in_review');
});

test('owner_pr_state: Changes requested with review-changes', () => {
    const s = owner_pr_state(owner_pr('needs-owner, review-changes'), { ci: 'success' });
    assert.deepEqual(s, { key: 'changes', label: 'Changes requested', tone: 'critical' });
    assert.equal(key_of(owner_pr('hold, review-changes'), { ci: 'pending' }), 'changes');
});

test('owner_pr_state: Checks failing when CI failed, whatever the review said', () => {
    const s = owner_pr_state(owner_pr('hold, review-ok'), { ci: 'failure' });
    assert.deepEqual(s, { key: 'failing', label: 'Checks failing', tone: 'critical' });
    assert.equal(key_of(owner_pr('needs-owner, review-changes'), { ci: 'failure' }), 'failing');
});

test('owner_pr_state: Conflicts when the PR doesn\'t merge cleanly, not Ready to merge (#175)', () => {
    const s = owner_pr_state(owner_pr('hold, review-ok'), { ci: 'success', mergeable: 'conflicting' });
    assert.deepEqual(s, { key: 'conflicts', label: 'Conflicts', tone: 'critical' });
    assert.equal(key_of(owner_pr('needs-owner, review-changes'), { mergeable: 'conflicting' }), 'conflicts');
    assert.equal(key_of(owner_pr('hold'), { ci: 'pending', mergeable: 'conflicting' }), 'conflicts');
    // failing checks still say so first
    assert.equal(key_of(owner_pr('hold, review-ok'), { ci: 'failure', mergeable: 'conflicting' }), 'failing');
});

test('owner_pr_state: a clean PR, or one whose mergeable state is unknown, is as before (#175)', () => {
    assert.equal(key_of(owner_pr('hold, review-ok'), { ci: 'success', mergeable: 'clean' }), 'ready');
    // GitHub still computing it, or no live data
    assert.equal(key_of(owner_pr('hold, review-ok'), { ci: 'success', mergeable: null }), 'ready');
    assert.equal(key_of(owner_pr('hold, review-ok')), 'ready');
    assert.equal(key_of(owner_pr('hold'), { mergeable: null }), 'in_review');
    assert.equal(key_of(owner_pr('hold, review-changes'), { mergeable: 'clean' }), 'changes');
});

test('owner_pr_state: the live labels win over the row; other rows have none', () => {
    assert.equal(key_of(owner_pr('hold'), { labels: ['hold', 'review-ok'], ci: 'success' }), 'ready');
    // hold taken off since the collect: no longer waiting on the owner
    assert.equal(key_of(owner_pr('hold, review-ok'), { labels: ['review-ok'] }), null);
    assert.equal(key_of(owner_pr('review-ok')), null);
    assert.equal(key_of(owner_pr('agent-stuck')), null);
    assert.equal(key_of(row({ labels: 'needs-owner, review-ok' })), null);
    assert.equal(key_of(owner_pr('hold, review-ok', { state: 'closed' })), null);
});

test('order_needs_you: Ready to merge first, the rest in their order', () => {
    const rows = [
        row({ item_id: 'issue', labels: 'agent-stuck' }),
        owner_pr('needs-owner', { item_id: 'review' }),
        owner_pr('hold, review-ok', { item_id: 'ready1' }),
        owner_pr('hold, review-changes', { item_id: 'changes' }),
        owner_pr('needs-owner, review-ok', { item_id: 'ready2' })
    ];
    const ids = order_needs_you(rows, r => owner_pr_state(r)).map(r => r.item_id);
    assert.deepEqual(ids, ['ready1', 'ready2', 'issue', 'review', 'changes']);
    // with live CI, a failing one drops back
    const live = r => owner_pr_state(r, { ci: r.item_id === 'ready1' ? 'failure' : 'success' });
    assert.deepEqual(order_needs_you(rows, live).map(r => r.item_id), [
        'ready2',
        'issue',
        'review',
        'ready1',
        'changes'
    ]);
    // a conflicting one isn't ready to merge either (#175)
    const conflicts = r => owner_pr_state(r, { mergeable: r.item_id === 'ready2' ? 'conflicting' : null });
    assert.deepEqual(order_needs_you(rows, conflicts).map(r => r.item_id), [
        'ready1',
        'issue',
        'review',
        'changes',
        'ready2'
    ]);
});

test('work_view groups each board into columns, in board order, Done newest first', () => {
    const rows = [
        row({ item_id: 'a', position: 2, number: 1 }),
        row({ item_id: 'b', position: 0, number: 2 }),
        row({ item_id: 'c', position: 1, number: 3, status: 'In Progress' }),
        row({ item_id: 'd', position: 3, number: 4, state: 'closed', closed_at: '2026-11-27T00:00:00Z' }),
        row({ item_id: 'e', position: 4, number: 5, state: 'closed', closed_at: '2026-11-28T00:00:00Z' }),
        // Done too long ago: counted, not shown
        row({ item_id: 'f', position: 5, number: 6, state: 'closed', closed_at: '2026-10-01T00:00:00Z' }),
        row({ item_id: 'g', board: 1, board_title: 'InvokeDB', repo: 'stevehetzl/invokedb', number: 9 })
    ];
    const v = work_view(rows, { now: NOW });
    assert.deepEqual(
        v.boards.map(b => b.title),
        ['InvokeDB', 'agent-console']
    );
    const evals = v.boards[1];
    assert.deepEqual(evals.columns.todo.map(r => r.item_id), ['b', 'a']);
    assert.deepEqual(evals.columns.in_progress.map(r => r.item_id), ['c']);
    assert.deepEqual(evals.columns.done.map(r => r.item_id), ['e', 'd']);
    assert.equal(evals.older_done, 1);
    assert.deepEqual(evals.repos, ['stevehetzl/agent-console']);
    assert.deepEqual(v.counts, { todo: 3, in_progress: 1, backlog: 0, done: 2 });
    assert.deepEqual(v.all_boards, [
        { board: 1, title: 'InvokeDB' },
        { board: 2, title: 'agent-console' }
    ]);
});

test('work_view: an open item with Status Done counts from its last update', () => {
    const v = work_view(
        [
            row({ item_id: 'a', status: 'Done', updated_at: '2026-11-28T00:00:00Z' }),
            row({ item_id: 'b', status: 'Done', updated_at: '2026-09-01T00:00:00Z' })
        ],
        { now: NOW }
    );
    assert.deepEqual(v.boards[0].columns.done.map(r => r.item_id), ['a']);
    assert.equal(v.boards[0].older_done, 1);
});

test('work_view: a quiet board shows its last done items, marked older (#166)', () => {
    const quiet = Array.from({ length: 12 }, (_, i) =>
        row({
            item_id: `q${i}`,
            number: 100 + i,
            state: 'closed',
            // Oct 1 .. Oct 12: all older than 14 days
            closed_at: `2026-10-${String(i + 1).padStart(2, '0')}T00:00:00Z`
        })
    );
    const busy = [
        row({ item_id: 'r', board: 1, board_title: 'InvokeDB', state: 'closed', closed_at: '2026-11-28T00:00:00Z' }),
        row({ item_id: 'o', board: 1, board_title: 'InvokeDB', state: 'closed', closed_at: '2026-10-01T00:00:00Z' })
    ];
    const v = work_view([...quiet, ...busy], { now: NOW });
    const [invokedb, evals] = v.boards;
    // The board with recent work is unchanged
    assert.deepEqual(invokedb.columns.done.map(r => r.item_id), ['r']);
    assert.equal(invokedb.columns.done[0].older, undefined);
    assert.equal(invokedb.older_done, 1);
    // The quiet one: its newest 10, newest first, each marked
    assert.deepEqual(
        evals.columns.done.map(r => r.item_id),
        ['q11', 'q10', 'q9', 'q8', 'q7', 'q6', 'q5', 'q4', 'q3', 'q2']
    );
    assert.ok(evals.columns.done.every(r => r.older === true));
    assert.equal(evals.older_done, 2);
    assert.equal(QUIET_DONE_SHOWN, 10);
    // And they reach the Done group
    const done = work_groups(v).find(g => g.key === 'done');
    assert.equal(done.count, 11);
    assert.equal(done.rows[0].item_id, 'r');
});

test('work_view: one board, and Needs you once per issue, PRs without a board included', () => {
    const rows = [
        row({ item_id: 'a', labels: 'agent-stuck', updated_at: '2026-11-28T00:00:00Z' }),
        // The same issue on a second board: listed once
        row({ item_id: 'a2', board: 3, board_title: 'other', labels: 'agent-stuck' }),
        row({ item_id: 'b', board: 1, board_title: 'InvokeDB', repo: 'stevehetzl/invokedb', number: 7, labels: 'you', updated_at: '2026-11-27T00:00:00Z' }),
        row({
            item_id: 'pr:stevehetzl/invokedb#430',
            board: null,
            board_title: null,
            kind: 'pr',
            repo: 'stevehetzl/invokedb',
            number: 430,
            labels: 'needs-owner',
            updated_at: '2026-11-29T11:00:00Z'
        })
    ];
    const all = work_view(rows, { now: NOW });
    assert.deepEqual(all.needs_you.map(r => r.item_id), ['pr:stevehetzl/invokedb#430', 'a', 'b']);

    const one = work_view(rows, { now: NOW, board: 1 });
    assert.deepEqual(one.boards.map(b => b.board), [1]);
    assert.deepEqual(one.needs_you.map(r => r.item_id), ['pr:stevehetzl/invokedb#430', 'b']);
    // Every board is still listed for the filter
    assert.equal(one.all_boards.length, 3);
});

test('work_view: a held PR in Needs you, ready to merge before newer items (#65)', () => {
    const rows = [
        row({ item_id: 'a', labels: 'agent-stuck', updated_at: '2026-11-29T10:00:00Z' }),
        row({
            item_id: 'pr:stevehetzl/agent-console#64',
            board: null,
            board_title: null,
            kind: 'pr',
            number: 64,
            labels: 'agent-pr, review-ok, hold',
            updated_at: '2026-11-28T00:00:00Z'
        })
    ];
    const ids = work_view(rows, { now: NOW }).needs_you.map(r => r.item_id);
    assert.deepEqual(ids, ['pr:stevehetzl/agent-console#64', 'a']);
});

test('relative_time: just now, minutes, hours, yesterday, then the date', () => {
    assert.equal(relative_time('2026-11-29T11:59:30Z', NOW), 'just now');
    assert.equal(relative_time('2026-11-29T13:00:00Z', NOW), 'just now');
    assert.equal(relative_time('2026-11-29T11:55:00Z', NOW), '5 min ago');
    assert.equal(relative_time('2026-11-29T10:00:00Z', NOW), '2 h ago');
    assert.equal(relative_time('2026-11-28T13:00:00Z', NOW), '23 h ago');
    assert.equal(relative_time('2026-11-28T11:00:00Z', NOW), 'yesterday');
    assert.equal(relative_time('2026-11-28 01:05:00 AM', NOW), 'yesterday');
    assert.equal(relative_time(Date.parse('2026-11-24T08:00:00Z'), NOW), 'Nov 24');
    assert.equal(relative_time('2025-12-30T08:00:00Z', NOW), 'Dec 30, 2025');
    assert.equal(relative_time(null, NOW), '–');
    assert.equal(relative_time('not a date', NOW), '–');
});

test('board_url: the owner of its repos and the board number', () => {
    assert.equal(
        board_url({ board: 2, repos: ['stevehetzl/agent-console'] }),
        'https://github.com/users/stevehetzl/projects/2'
    );
    assert.equal(board_url({ board: 2, repos: [] }), null);
});

test("label_tone: the owner's labels, the review's verdicts, everything else muted", () => {
    assert.equal(label_tone('you'), 'owner');
    assert.equal(label_tone('needs-owner'), 'owner');
    assert.equal(label_tone('agent-stuck'), 'owner');
    assert.equal(label_tone('review-changes'), 'critical');
    assert.equal(label_tone('review-ok'), 'good');
    for (const l of ['enhancement', 'bug', 'documentation', 'chore', 'agent', 'agent-pr', 'hold']) {
        assert.equal(label_tone(l), 'muted', l);
    }
});

test("label_badges: the owner's first, then the review's, then the rest in order", () => {
    assert.deepEqual(label_badges(row({ labels: 'bug, review-ok, agent, you' })), [
        { name: 'you', tone: 'owner' },
        { name: 'review-ok', tone: 'good' },
        { name: 'bug', tone: 'muted' },
        { name: 'agent', tone: 'muted' }
    ]);
    assert.deepEqual(label_badges(row({ labels: null })), []);
});

test("pr_of: an issue's linked PR, a PR item itself, none for a draft", () => {
    assert.deepEqual(pr_of(row({ pr: 40, pr_state: 'merged' })), {
        number: 40,
        state: 'merged',
        url: 'https://github.com/stevehetzl/agent-console/pull/40'
    });
    assert.deepEqual(pr_of(row({ kind: 'pr', number: 41, state: 'open' })), {
        number: 41,
        state: 'open',
        url: 'https://github.com/stevehetzl/agent-console/pull/41'
    });
    assert.equal(pr_of(row({ pr: null })), null);
    assert.equal(pr_of(row({ kind: 'draft', repo: null, number: null })), null);
});

test('work_groups: Needs you first and not repeated, then In Progress, Todo, Backlog, Done', () => {
    const invokedb = { board: 1, board_title: 'InvokeDB', repo: 'stevehetzl/invokedb' };
    const rows = [
        row({ item_id: 'b2', position: 1, number: 21 }),
        row({ item_id: 'b0', position: 0, number: 20 }),
        row({
            item_id: 'stuck',
            position: 2,
            number: 22,
            status: 'In Progress',
            labels: 'agent-stuck',
            updated_at: '2026-11-29T10:00:00Z'
        }),
        row({ item_id: 'prog', position: 3, number: 23, status: 'In Progress' }),
        row({ ...invokedb, item_id: 'i1', position: 5, number: 1 }),
        row({ ...invokedb, item_id: 'i0', position: 4, number: 2, labels: 'you' }),
        row({ item_id: 'bl1', position: 7, number: 40, status: 'Backlog' }),
        row({ item_id: 'bl0', position: 6, number: 41, status: 'Backlog' }),
        row({ ...invokedb, item_id: 'bl2', position: 8, number: 42, status: 'Backlog' }),
        row({ item_id: 'blyou', position: 9, number: 43, status: 'Backlog', labels: 'needs-owner' }),
        row({ item_id: 'bl3', position: 10, number: 44, status: 'Backlog', labels: 'you' }),
        row({ item_id: 'd1', number: 30, state: 'closed', closed_at: '2026-11-27T00:00:00Z' }),
        row({ ...invokedb, item_id: 'd2', number: 31, state: 'closed', closed_at: '2026-11-28T00:00:00Z' })
    ];
    const groups = work_groups(work_view(rows, { now: NOW }));
    assert.deepEqual(
        groups.map(g => g.key),
        ['needs_you', 'in_progress', 'todo', 'backlog', 'done']
    );
    const ids = Object.fromEntries(groups.map(g => [g.key, g.rows.map(r => r.item_id)]));
    assert.deepEqual(ids.needs_you, ['stuck', 'i0', 'blyou']);
    // Not repeated in their status groups
    assert.deepEqual(ids.in_progress, ['prog']);
    // By board, then board order; Backlog items aren't in Todo
    assert.deepEqual(ids.todo, ['i1', 'b0', 'b2']);
    // Backlog outranks `you` (bl3), not `needs-owner` (blyou)
    assert.deepEqual(ids.backlog, ['bl2', 'bl0', 'bl1', 'bl3']);
    // Newest first across boards
    assert.deepEqual(ids.done, ['d2', 'd1']);
    assert.deepEqual(
        groups.map(g => g.count),
        [3, 1, 3, 4, 2]
    );
    assert.ok(groups.every(g => g.hidden === 0));
});

test('page_of: clamps the page asked for and slices by it', () => {
    assert.deepEqual(page_of(47, 2), { page: 2, pages: 5, start: 10, end: 20 });
    assert.deepEqual(page_of(47, 5), { page: 5, pages: 5, start: 40, end: 47 });
    assert.deepEqual(page_of(47, 9), { page: 5, pages: 5, start: 40, end: 47 });
    assert.deepEqual(page_of(47, 0), { page: 1, pages: 5, start: 0, end: 10 });
    assert.deepEqual(page_of(47, '3'), { page: 3, pages: 5, start: 20, end: 30 });
    for (const bad of ['all', 'x', '2.5', undefined]) {
        assert.equal(page_of(47, bad).page, 1, String(bad));
    }
    assert.deepEqual(page_of(0, 3), { page: 1, pages: 1, start: 0, end: 0 });
    assert.deepEqual(page_of(10, 2), { page: 1, pages: 1, start: 0, end: 10 });
});

test('work_groups: Done pages through 10 at a time, newest first', () => {
    const rows = Array.from({ length: 13 }, (_, i) =>
        row({
            item_id: `d${i}`,
            number: i + 1,
            position: 12 - i,
            state: 'closed',
            closed_at: new Date(NOW - (i + 1) * 3600_000).toISOString()
        })
    );
    const view = work_view(rows, { now: NOW });
    const done = work_groups(view).find(g => g.key === 'done');
    assert.equal(done.count, 13);
    assert.equal(done.hidden, 3);
    assert.deepEqual(
        done.rows.map(r => r.item_id),
        Array.from({ length: 10 }, (_, i) => `d${i}`)
    );
    assert.deepEqual(done.page, { page: 1, pages: 2, start: 0, end: 10 });
    const second = work_groups(view, { done_page: '2' }).find(g => g.key === 'done');
    assert.deepEqual(
        second.rows.map(r => r.item_id),
        ['d10', 'd11', 'd12']
    );
    assert.equal(second.hidden, 10);
    assert.deepEqual(second.page, { page: 2, pages: 2, start: 10, end: 13 });
    // The old "Show all" link's ?done=all is page 1
    const old = work_groups(view, { done_page: 'all' }).find(g => g.key === 'done');
    assert.equal(old.page.page, 1);
});

test("board_summaries: each board's Todo, In Progress, Backlog and Done", () => {
    const rows = [
        row({ item_id: 'a' }),
        row({ item_id: 'b', status: 'In Progress' }),
        row({ item_id: 'c', state: 'closed', closed_at: '2026-11-28T00:00:00Z' }),
        row({ item_id: 'd', board: 1, board_title: 'InvokeDB' }),
        row({ item_id: 'e', status: 'Backlog' }),
        row({ item_id: 'f', status: 'Backlog' })
    ];
    assert.deepEqual(board_summaries(work_view(rows, { now: NOW })), [
        { board: 1, title: 'InvokeDB', todo: 1, in_progress: 0, backlog: 0, done: 0 },
        { board: 2, title: 'agent-console', todo: 1, in_progress: 1, backlog: 2, done: 1 }
    ]);
});
test('diff_rows inserts new items, updates only changed fields and deletes removed ones', () => {
    const stored = [
        { _id: '1', ...row({ item_id: 'a', status: 'Todo' }) },
        { _id: '2', ...row({ item_id: 'b' }) },
        { _id: '3', ...row({ item_id: 'gone' }) },
        // The same item stored twice: the second copy goes
        { _id: '4', ...row({ item_id: 'b' }) }
    ];
    const fresh = [
        row({ item_id: 'a', status: 'In Progress', labels: 'agent' }),
        row({ item_id: 'b' }),
        row({ item_id: 'new' })
    ];
    const d = diff_rows(stored, fresh);
    assert.deepEqual(d.insert.map(r => r.item_id), ['new']);
    assert.deepEqual(d.update, [{ _id: '1', status: 'In Progress', labels: 'agent' }]);
    assert.deepEqual(d.remove.sort(), ['3', '4']);
});

test('diff_rows: InvokeDB date and number forms, and empty values, are not changes', () => {
    const stored = [
        {
            _id: '1',
            ...row({
                item_id: 'a',
                position: '0',
                board: '2',
                // The old InvokeDB date form, to the minute
                updated_at: '2026-11-28 10:00:00 AM',
                labels: '',
                closed_at: undefined
            })
        }
    ];
    const fresh = [row({ item_id: 'a', updated_at: '2026-11-28T10:00:31Z', labels: null })];
    assert.deepEqual(diff_rows(stored, fresh), { insert: [], update: [], remove: [] });

    // A value that became empty is cleared
    const cleared = diff_rows([{ _id: '1', ...row({ item_id: 'a', labels: 'you' }) }], [row({ item_id: 'a' })]);
    assert.deepEqual(cleared.update, [{ _id: '1', labels: null }]);
});

test('can_replace: a read with no board items never wipes stored ones', () => {
    const stored = [row({ item_id: 'a' }), row({ item_id: 'pr:x#1', board: null })];
    const only_prs = [row({ item_id: 'pr:x#1', board: null })];
    // A token that can't see the boards: only the needs-owner PRs came back
    assert.equal(can_replace(stored, only_prs), false);
    assert.equal(can_replace(stored, []), false);
    // Something was read, or nothing was stored: fine
    assert.equal(can_replace(stored, [row({ item_id: 'b' })]), true);
    assert.equal(can_replace([], only_prs), true);
    assert.equal(can_replace(only_prs, []), true);
});

test('copy_state: fresh under 15 s, stale until 2 min, then wait (and wait when never read)', () => {
    const at = 1_000_000;
    assert.equal(copy_state(null, at), 'wait');
    assert.equal(copy_state({ fetched_at: 0 }, at), 'wait');
    assert.equal(copy_state({ fetched_at: at }, at + 14_999), 'fresh');
    assert.equal(copy_state({ fetched_at: at }, at + REFRESH_AFTER_MS), 'stale');
    assert.equal(copy_state({ fetched_at: at }, at + WAIT_AFTER_MS - 1), 'stale');
    assert.equal(copy_state({ fetched_at: at }, at + WAIT_AFTER_MS), 'wait');
    // InvokeDB may hand numbers back as strings
    assert.equal(copy_state({ fetched_at: String(at) }, at + 1000), 'fresh');
});

test('may_refresh: one at a time, a dead lock expires, and not when just refreshed', () => {
    const now = 5_000_000;
    const stale = { fetched_at: now - 30_000, refreshing_at: 0 };
    assert.equal(may_refresh(stale, now), true);
    assert.equal(may_refresh(null, now), true);
    // Another refresh is running
    assert.equal(may_refresh({ ...stale, refreshing_at: now - 5_000 }, now), false);
    // …unless it started over LOCK_MS ago and died
    assert.equal(may_refresh({ ...stale, refreshing_at: now - LOCK_MS }, now), true);
    // Fresh: a visit doesn't refresh, the pinger (force) does
    const fresh = { fetched_at: now - 2_000, refreshing_at: 0 };
    assert.equal(may_refresh(fresh, now), false);
    assert.equal(may_refresh(fresh, now, { force: true }), true);
    // force never skips the lock
    assert.equal(may_refresh({ ...fresh, refreshing_at: now - 1_000 }, now, { force: true }), false);
});

test('home_boards: each repo to the board with most of its items, a tie to the lower number (#143)', () => {
    const homes = home_boards([
        row({ item_id: 'a', board: 3, board_title: 'other' }),
        row({ item_id: 'b', board: 2 }),
        row({ item_id: 'c', board: 2 }),
        row({ item_id: 'd', board: 5, board_title: 'five', repo: 'stevehetzl/invokedb' }),
        row({ item_id: 'e', board: 1, board_title: 'InvokeDB', repo: 'stevehetzl/invokedb' }),
        row({ item_id: 'f', board: null, board_title: null, repo: 'stevehetzl/dash' })
    ]);
    assert.deepEqual(homes.get('stevehetzl/agent-console'), { board: 2, title: 'agent-console' });
    assert.deepEqual(homes.get('stevehetzl/invokedb'), { board: 1, title: 'InvokeDB' });
    assert.equal(homes.has('stevehetzl/dash'), false);
});

test('short_repo: the name after the owner', () => {
    assert.equal(short_repo('stevehetzl/dash'), 'dash');
    assert.equal(short_repo('dash'), 'dash');
    assert.equal(short_repo(null), '');
});

test('work_view: a PR off the boards takes its repo board name and filter, else its short name (#143)', () => {
    const pr = (repo, number) =>
        row({
            item_id: `pr:${repo}#${number}`,
            board: null,
            board_title: null,
            kind: 'pr',
            repo,
            number,
            labels: 'needs-owner'
        });
    const rows = [
        row({ item_id: 'a' }),
        row({ item_id: 'b', board: 1, board_title: 'InvokeDB', repo: 'stevehetzl/invokedb' }),
        pr('stevehetzl/invokedb', 430),
        pr('stevehetzl/agent-console', 64),
        pr('stevehetzl/dash', 5)
    ];
    const titles = v => v.needs_you.map(r => [r.item_id, r.board_title]);
    assert.deepEqual(titles(work_view(rows, { now: NOW })), [
        ['pr:stevehetzl/invokedb#430', 'InvokeDB'],
        ['pr:stevehetzl/agent-console#64', 'agent-console'],
        ['pr:stevehetzl/dash#5', 'dash']
    ]);
    // Each board's filter lists its repo's PRs; a repo on no board only under All
    assert.deepEqual(titles(work_view(rows, { now: NOW, board: 1 })), [
        ['pr:stevehetzl/invokedb#430', 'InvokeDB']
    ]);
    assert.deepEqual(titles(work_view(rows, { now: NOW, board: 2 })), [
        ['pr:stevehetzl/agent-console#64', 'agent-console']
    ]);
    // The stored rows aren't changed
    assert.equal(rows[2].board_title, null);
});
