import assert from 'node:assert/strict';
import { test } from 'node:test';
import { board_repos, check_draft, file_issue, fill_refs, github_error, to_create } from '../lib/issue-create.mjs';

const OWNER = { login: 'stevehetzl', token: 'tok' };
const repos = board_repos([
    { repo: 'stevehetzl/invokedb' },
    { repo: 'stevehetzl/agent-console' },
    { repo: null },
    { repo: 'not a repo' },
    { repo: 'stevehetzl/invokedb' }
]);
const draft = { repo: 'stevehetzl/invokedb', title: ' Add a thing ', body: 'Why', labels: ['enhancement'] };

test('board_repos keeps the boards’ repos, by lowercase name', () => {
    assert.deepEqual([...repos.entries()], [
        ['stevehetzl/invokedb', 'stevehetzl/invokedb'],
        ['stevehetzl/agent-console', 'stevehetzl/agent-console']
    ]);
});

test('check_draft refuses when signed out', () => {
    for (const session of [null, undefined, { login: 'x' }, { token: 't' }]) {
        const r = check_draft(draft, { session, repos });
        assert.equal(r.ok, false);
        assert.match(r.error, /Sign in/);
    }
});

test('check_draft refuses a repo that isn’t on a board, whatever the browser sent', () => {
    for (const repo of ['stevehetzl/secret', 'evil/invokedb', '../stevehetzl/invokedb', 'stevehetzl/invokedb/x']) {
        const r = check_draft({ ...draft, repo }, { session: OWNER, repos });
        assert.equal(r.ok, false, repo);
        assert.match(r.error, /isn’t on any of the boards/);
    }
    assert.match(check_draft({ ...draft, repo: null }, { session: OWNER, repos }).error, /no repo/);
    assert.equal(check_draft(draft, { session: OWNER, repos: new Map() }).ok, false);
});

test('check_draft passes a draft on a board, with the board’s spelling of the repo', () => {
    assert.deepEqual(check_draft({ ...draft, repo: 'SteveHetzl/InvokeDB' }, { session: OWNER, repos }), {
        ok: true,
        issue: { repo: 'stevehetzl/invokedb', title: 'Add a thing', body: 'Why', labels: ['enhancement'] }
    });
});

test('check_draft adds `agent` only for hand to agents', () => {
    const labels = ['bug', 'agent', 'bug', '', 7];
    assert.deepEqual(check_draft({ ...draft, labels }, { session: OWNER, repos }).issue.labels, ['bug']);
    assert.deepEqual(check_draft({ ...draft, labels, agent: true }, { session: OWNER, repos }).issue.labels, [
        'bug',
        'agent'
    ]);
    assert.deepEqual(check_draft({ ...draft, labels: undefined, agent: 'yes' }, { session: OWNER, repos }).issue.labels, []);
});

test('check_draft needs a title of a sensible size', () => {
    assert.match(check_draft({ ...draft, title: '  ' }, { session: OWNER, repos }).error, /no title/);
    assert.match(check_draft({ ...draft, title: 'x'.repeat(257) }, { session: OWNER, repos }).error, /over 256/);
});

test('fill_refs puts in the numbers of drafts created, and names the missing ones', () => {
    const created = [{ repo: 'stevehetzl/invokedb', number: 12, url: 'u' }, null];
    assert.deepEqual(fill_refs('After #draft-1 and #draft-2, then #draft-2. Not #draft-1x.', created), {
        body: 'After stevehetzl/invokedb#12 and #draft-2, then #draft-2. Not #draft-1x.',
        missing: [2]
    });
    assert.deepEqual(fill_refs('No links', []), { body: 'No links', missing: [] });
    assert.deepEqual(fill_refs('#draft-9', created).missing, [9]);
});

test('to_create takes the checked cards not yet created, in order (a retry files no duplicates)', () => {
    const cards = [
        { include: true, created: null },
        { include: false, created: null },
        { include: true, created: { number: 3 } },
        { include: true, created: null }
    ];
    assert.deepEqual(to_create(cards), [0, 3]);
    assert.deepEqual(to_create([]), []);
});

function fake(answers) {
    const calls = [];
    const f = async (url, init = {}) => {
        calls.push({ url, ...init });
        const [status, body] = answers.shift();
        return { ok: status < 300, status, json: async () => body };
    };
    return { f, calls };
}

const issue = { repo: 'stevehetzl/invokedb', title: 'Add a thing', body: 'Why', labels: ['bug', 'agent'] };

test('file_issue posts the issue with the owner’s token', async () => {
    const { f, calls } = fake([
        [200, [{ number: 4, title: 'Other', html_url: 'x' }, { number: 5, title: 'Add a thing', pull_request: {} }]],
        [201, { number: 9, html_url: 'https://github.com/stevehetzl/invokedb/issues/9' }]
    ]);
    const r = await file_issue({ issue, session: OWNER, fetch: f, now: Date.parse('2026-11-29T12:00:00Z') });
    assert.deepEqual(r, {
        ok: true,
        repo: 'stevehetzl/invokedb',
        number: 9,
        url: 'https://github.com/stevehetzl/invokedb/issues/9',
        existing: false
    });
    assert.match(calls[0].url, /\/repos\/stevehetzl\/invokedb\/issues\?state=open&creator=stevehetzl&since=2026-11-28T12/);
    assert.equal(calls[1].method, 'POST');
    assert.equal(calls[1].url, 'https://api.github.com/repos/stevehetzl/invokedb/issues');
    assert.equal(calls[1].headers.authorization, 'Bearer tok');
    assert.deepEqual(JSON.parse(calls[1].body), { title: 'Add a thing', body: 'Why', labels: ['bug', 'agent'] });
});

test('file_issue returns an open issue of the same title instead of filing it twice', async () => {
    const labels = [{ name: 'bug' }, { name: 'Agent' }];
    const { f, calls } = fake([[200, [{ number: 7, title: 'Add a thing', html_url: 'u7', labels }]]]);
    const r = await file_issue({ issue, session: OWNER, fetch: f });
    assert.deepEqual(r, { ok: true, repo: 'stevehetzl/invokedb', number: 7, url: 'u7', existing: true });
    assert.equal(calls.length, 1);
});

test('file_issue adds `agent` to an issue already filed without it', async () => {
    const { f, calls } = fake([
        [200, [{ number: 7, title: 'Add a thing', html_url: 'u7', labels: [{ name: 'bug' }] }]],
        [200, [{ name: 'bug' }, { name: 'agent' }]]
    ]);
    const r = await file_issue({ issue, session: OWNER, fetch: f });
    assert.deepEqual(r, { ok: true, repo: 'stevehetzl/invokedb', number: 7, url: 'u7', existing: true });
    assert.equal(calls.length, 2);
    assert.equal(calls[1].method, 'POST');
    assert.equal(calls[1].url, 'https://api.github.com/repos/stevehetzl/invokedb/issues/7/labels');
    assert.equal(calls[1].headers.authorization, 'Bearer tok');
    assert.deepEqual(JSON.parse(calls[1].body), { labels: ['agent'] });
});

test('file_issue says so when an issue already filed can’t get its labels', async () => {
    const { f } = fake([
        [200, [{ number: 7, title: 'Add a thing', html_url: 'u7', labels: [] }]],
        [403, { message: 'Forbidden' }]
    ]);
    const r = await file_issue({ issue, session: OWNER, fetch: f });
    assert.equal(r.ok, false);
    assert.match(r.error, /Already filed as stevehetzl\/invokedb#7, but adding bug, agent failed: .*HTTP 403: Forbidden/);
});

test('file_issue reports GitHub’s refusal and network errors, never retrying the POST', async () => {
    const { f, calls } = fake([
        [200, []],
        [404, { message: 'Not Found' }]
    ]);
    const r = await file_issue({ issue, session: OWNER, fetch: f });
    assert.equal(r.ok, false);
    assert.match(r.error, /HTTP 404: Not Found/);
    assert.equal(calls.length, 2);
    const down = await file_issue({
        issue,
        session: OWNER,
        fetch: async () => {
            throw new TypeError('fetch failed');
        }
    });
    assert.deepEqual(down, { ok: false, error: 'Couldn’t reach GitHub. Try again.' });
});

test('github_error never echoes more than the message', () => {
    assert.match(github_error(401, {}), /Sign out and in/);
    assert.equal(github_error(422, { message: 'Validation Failed' }), 'GitHub answered HTTP 422: Validation Failed.');
    assert.equal(github_error(500, null), 'GitHub answered HTTP 500.');
});
