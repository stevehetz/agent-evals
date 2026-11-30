import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    can_toggle,
    check_toggle,
    has_agent_label,
    label_error,
    label_request,
    PENDING_MS,
    shown_has
} from '../lib/label-toggle.mjs';

const issue = { kind: 'issue', state: 'open', repo: 'stevehetzl/agent-console', number: 39, labels: 'enhancement' };
const rows = [
    issue,
    { kind: 'issue', state: 'closed', repo: 'stevehetzl/agent-console', number: 38, labels: 'agent' },
    { kind: 'pr', state: 'open', repo: 'stevehetzl/agent-console', number: 82, labels: 'agent-pr' },
    { kind: 'draft', state: 'open', repo: null, number: null, labels: null }
];
const owner = 'stevehetzl';
const me = { login: 'stevehetzl', token: 't' };

test('can_toggle: open issues only, not PRs, drafts or closed issues', () => {
    assert.equal(can_toggle(rows[0]), true);
    assert.equal(can_toggle(rows[1]), false);
    assert.equal(can_toggle(rows[2]), false);
    assert.equal(can_toggle(rows[3]), false);
    assert.equal(can_toggle({ ...issue, repo: 'not a repo' }), false);
    assert.equal(can_toggle(null), false);
});

test('has_agent_label: the exact label, not agent-pr or agent-stuck', () => {
    assert.equal(has_agent_label({ labels: 'bug, agent' }), true);
    assert.equal(has_agent_label({ labels: 'agent-pr, agent-stuck' }), false);
    assert.equal(has_agent_label({ labels: null }), false);
});

test('check_toggle: the owner on an open issue of the boards', () => {
    assert.deepEqual(check_toggle({ session: me, owner, rows, repo: issue.repo, number: 39, add: true }), {
        ok: true,
        repo: issue.repo,
        number: 39,
        add: true
    });
    // logins are case-insensitive
    const r = check_toggle({ session: { login: 'SteveHetzl', token: 't' }, owner, rows, repo: issue.repo, number: 39, add: false });
    assert.equal(r.ok, true);
});

test('check_toggle: signed out or anyone else is refused', () => {
    for (const session of [null, { login: 'someone', token: 't' }, { login: 'stevehetzl', token: '' }]) {
        const r = check_toggle({ session, owner, rows, repo: issue.repo, number: 39, add: true });
        assert.equal(r.ok, false);
        assert.match(r.ok ? '' : r.error, /Sign in/);
    }
    assert.equal(check_toggle({ session: me, owner: '', rows, repo: issue.repo, number: 39, add: true }).ok, false);
});

test('check_toggle: a repo or number not on the boards is refused', () => {
    const forged = [
        { repo: 'evil/agent-console', number: 39 },
        { repo: 'stevehetzl/agent-console ', number: 39 },
        { repo: 'STEVEHETZL/agent-console', number: 39 },
        { repo: 'stevehetzl/agent-console', number: 40 },
        { repo: 'stevehetzl/agent-console', number: '39' },
        { repo: 'stevehetzl/agent-console', number: 39.5 },
        { repo: ['stevehetzl/agent-console'], number: 39 },
        { repo: 'stevehetzl/agent-console/../x', number: 39 }
    ];
    for (const f of forged) {
        const r = check_toggle({ session: me, owner, rows, ...f, add: true });
        assert.equal(r.ok, false, JSON.stringify(f));
    }
    // add must be a boolean
    assert.equal(check_toggle({ session: me, owner, rows, repo: issue.repo, number: 39, add: 'true' }).ok, false);
});

test('check_toggle: PRs, drafts and closed issues on the boards are refused', () => {
    assert.equal(check_toggle({ session: me, owner, rows, repo: issue.repo, number: 38, add: true }).ok, false);
    assert.equal(check_toggle({ session: me, owner, rows, repo: issue.repo, number: 82, add: true }).ok, false);
});

test('label_request: add posts the label, remove deletes it', () => {
    assert.deepEqual(label_request({ repo: 'a/b', number: 7, add: true }), {
        method: 'POST',
        path: '/repos/a/b/issues/7/labels',
        body: { labels: ['agent'] }
    });
    assert.deepEqual(label_request({ repo: 'a/b', number: 7, add: false }), {
        method: 'DELETE',
        path: '/repos/a/b/issues/7/labels/agent'
    });
});

test('label_error: success, an already-removed label, and refusals', () => {
    assert.equal(label_error(200, true), null);
    assert.equal(label_error(200, false), null);
    assert.equal(label_error(404, false, 'Label does not exist'), null);
    assert.match(label_error(404, false, 'Not Found') || '', /no write access/);
    assert.match(label_error(404, false) || '', /no write access/);
    assert.match(label_error(404, true) || '', /no write access/);
    assert.match(label_error(403, false) || '', /no write access/);
    assert.match(label_error(401, true) || '', /sign in again/);
    assert.match(label_error(500, true) || '', /nothing changed/);
});

test('shown_has: the toggle answer until it is old, else the copy', () => {
    assert.equal(shown_has(false, null, 0), false);
    assert.equal(shown_has(false, { has: true, at: 1000 }, 1000 + 5000), true);
    assert.equal(shown_has(false, { has: true, at: 1000 }, 1000 + PENDING_MS), false);
});
