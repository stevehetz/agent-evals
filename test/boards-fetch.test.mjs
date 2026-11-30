import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    BOARD_ITEMS_QUERY,
    BOARDS_QUERY,
    boards_error_kind,
    fetch_board_items,
    NEEDS_OWNER_QUERY
} from '../lib/boards-fetch.mjs';

function issue(id, number, over = {}) {
    return {
        id,
        updatedAt: '2026-11-28T10:00:00Z',
        fieldValueByName: { name: 'Todo' },
        content: {
            __typename: 'Issue',
            number,
            title: `Issue ${number}`,
            state: 'OPEN',
            url: `https://github.com/stevehetzl/agent-console/issues/${number}`,
            closedAt: null,
            updatedAt: '2026-11-28T10:00:00Z',
            repository: { nameWithOwner: 'stevehetzl/agent-console' },
            labels: { nodes: [{ name: 'agent' }] },
            assignees: { nodes: [] },
            closedByPullRequestsReferences: { nodes: [] },
            ...over
        }
    };
}

/** A fake GitHub client: answers each query from `boards`, and records every call. */
function fake_github({ boards = {}, projects = null, needs_owner = [], fail = null } = {}) {
    const calls = [];
    return {
        calls,
        async graphql(query, vars) {
            calls.push({ query, vars });
            if (fail) throw new Error(fail);
            if (query === BOARDS_QUERY) {
                if (projects === 'none') return { repositoryOwner: {} };
                const nodes = projects ?? Object.keys(boards).map(n => ({
                    number: Number(n),
                    title: `Board ${n}`,
                    closed: false
                }));
                return { repositoryOwner: { projectsV2: { nodes } } };
            }
            if (query === BOARD_ITEMS_QUERY) {
                const pages = boards[vars.number];
                const at = vars.cursor ? Number(vars.cursor) : 0;
                const last = at === pages.length - 1;
                return {
                    repositoryOwner: {
                        projectV2: {
                            items: {
                                nodes: pages[at],
                                pageInfo: { hasNextPage: !last, endCursor: last ? null : String(at + 1) }
                            }
                        }
                    }
                };
            }
            if (query === NEEDS_OWNER_QUERY) return { search: { nodes: needs_owner } };
            throw new Error('unknown query');
        }
    };
}

test('fetch_board_items reads every page of every open board in board order', async () => {
    const gh = fake_github({
        projects: [
            { number: 2, title: 'agent-console', closed: false },
            { number: 9, title: 'old', closed: true },
            null
        ],
        boards: {
            2: [[issue('a', 1), null, issue('b', 2)], [issue('c', 3, { state: 'CLOSED' })]]
        }
    });
    const rows = await fetch_board_items(gh, ['stevehetzl']);
    assert.deepEqual(
        rows.map(r => [r.item_id, r.board, r.board_title, r.position, r.state]),
        [
            ['a', 2, 'agent-console', 0, 'open'],
            ['b', 2, 'agent-console', 1, 'open'],
            ['c', 2, 'agent-console', 2, 'closed']
        ]
    );
    // The closed board isn't read; the second page was asked for by its cursor
    const item_calls = gh.calls.filter(c => c.query === BOARD_ITEMS_QUERY);
    assert.deepEqual(item_calls.map(c => [c.vars.number, c.vars.cursor]), [[2, null], [2, '1']]);
    assert.equal(rows[0].labels, 'agent');
});

test('fetch_board_items adds each owner\'s open PRs labelled needs-owner, with no board', async () => {
    const gh = fake_github({
        boards: { 1: [[issue('a', 1)]] },
        needs_owner: [
            {
                number: 430,
                title: 'Touch .github',
                url: 'https://github.com/stevehetzl/invokedb/pull/430',
                updatedAt: '2026-11-29T09:00:00Z',
                repository: { nameWithOwner: 'stevehetzl/invokedb' },
                labels: { nodes: [{ name: 'needs-owner' }] }
            },
            {} // an issue the search matched, not a PR
        ]
    });
    const rows = await fetch_board_items(gh, ['stevehetzl', 'other']);
    const prs = rows.filter(r => r.board === null);
    assert.equal(prs.length, 2); // one per owner (the fake answers the same)
    assert.equal(prs[0].item_id, 'pr:stevehetzl/invokedb#430');
    assert.equal(prs[0].labels, 'needs-owner');
    const search = gh.calls.find(c => c.query === NEEDS_OWNER_QUERY);
    assert.match(search.vars.q, /label:needs-owner,hold user:stevehetzl/);
});

test('fetch_board_items leaves out the replay sandbox\'s items and PRs (#106)', async () => {
    const sandbox = { repository: { nameWithOwner: 'stevehetzl/pipeline-sandbox' } };
    const gh = fake_github({
        boards: { 1: [[issue('a', 1), issue('s', 2, sandbox)]] },
        needs_owner: [
            {
                number: 5,
                title: 'Replay PR',
                url: 'https://github.com/stevehetzl/pipeline-sandbox/pull/5',
                updatedAt: '2026-11-29T09:00:00Z',
                ...sandbox,
                labels: { nodes: [{ name: 'needs-owner' }] }
            }
        ]
    });
    const rows = await fetch_board_items(gh, ['stevehetzl']);
    assert.deepEqual(rows.map(r => r.item_id), ['a']);
});

test('fetch_board_items throws when the token can\'t read the boards, or GitHub fails', async () => {
    await assert.rejects(
        fetch_board_items(fake_github({ projects: 'none' }), ['stevehetzl']),
        /needs read:project/
    );
    await assert.rejects(
        fetch_board_items(fake_github({ fail: 'GraphQL: [{"type":"RATE_LIMITED"}]' }), ['x']),
        /RATE_LIMITED/
    );
});

test('fetch_board_items with no owners makes no calls', async () => {
    const gh = fake_github();
    assert.deepEqual(await fetch_board_items(gh, []), []);
    assert.equal(gh.calls.length, 0);
});

test('boards_error_kind tells a rate limit and a token without access from other errors', () => {
    assert.equal(boards_error_kind(new Error('GraphQL: [{"type":"RATE_LIMITED"}]')), 'rate_limit');
    assert.equal(boards_error_kind(new Error('API rate limit exceeded')), 'rate_limit');
    assert.equal(boards_error_kind(new Error("can't read x's boards (the token needs read:project)")), 'access');
    assert.equal(boards_error_kind(new Error('GraphQL: {"message":"Bad credentials"}')), 'access');
    assert.equal(boards_error_kind(new Error('fetch failed')), 'error');
    assert.equal(boards_error_kind('boom'), 'error');
});
