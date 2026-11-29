import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bridge_url, plan_repos, sse_parser, visible_text } from '../lib/plan-stream.mjs';

test('sse_parser returns whole events across chunk boundaries', () => {
    const p = sse_parser();
    assert.deepEqual(p.feed('event: session\ndata: {"type":"session","session_id":"a"}\n\nevent: te'), [
        { type: 'session', session_id: 'a' }
    ]);
    assert.deepEqual(p.feed('xt\ndata: {"type":"text","delta":"Hel'), []);
    assert.deepEqual(p.feed('lo"}\n\n'), [{ type: 'text', delta: 'Hello' }]);
    // CRLF line endings, junk and events without a type are skipped
    assert.deepEqual(p.feed('data: not json\r\n\r\ndata: {"x":1}\n\ndata: {"type":"denied","name":"Bash"}\r\n\r\n'), [
        { type: 'denied', name: 'Bash' }
    ]);
});

test('plan_repos: the repos the bridge has, distinct, the console first', () => {
    const rows = [
        { repo: 'stevehetzl/invokedb' },
        { repo: 'stevehetzl/agent-console' },
        { repo: null },
        { repo: 'stevehetzl/agent-pipeline' },
        { repo: 'stevehetzl/invokedb' }
    ];
    assert.deepEqual(plan_repos(rows), [
        'stevehetzl/agent-console',
        'stevehetzl/agent-pipeline',
        'stevehetzl/invokedb'
    ]);
    assert.deepEqual(plan_repos([]), []);
});

test('visible_text hides the draft block, even one still streaming', () => {
    assert.equal(visible_text('Plan:\n```issue-drafts\n[{"title":"x"}]\n```\n'), 'Plan:');
    assert.equal(visible_text('Plan:\n```issue-drafts\n[{"ti'), 'Plan:');
    assert.equal(visible_text('Just text'), 'Just text');
});

test('bridge_url accepts only an origin', () => {
    assert.equal(bridge_url('https://mini.tail0.ts.net:8443/'), 'https://mini.tail0.ts.net:8443');
    assert.equal(bridge_url(''), null);
    assert.equal(bridge_url(undefined), null);
    assert.equal(bridge_url('javascript:alert(1)'), null);
    assert.equal(bridge_url('https://mini.ts.net/path'), null);
});
