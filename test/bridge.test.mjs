import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    ALLOWED,
    DENIED,
    MAX_PROMPT,
    claude_args,
    cors_headers,
    extract_drafts,
    plan_request,
    refuse,
    settings,
    sse,
    stream_events
} from '../bridge/lib.mjs';

const S = settings({ BRIDGE_OWNER: 'owner@example.com', BRIDGE_REPOS: 'me/app=/tmp/app' });
const ID = '3a54b24a-3677-47b2-a1a2-806436cd3643';

test('settings: defaults, and the repo list and origins from the environment', () => {
    const d = settings({ BRIDGE_OWNER: 'a@b.c' });
    assert.equal(d.port, 8787);
    assert.equal(d.timeout_ms, 300_000);
    assert.ok(d.origins.includes('https://console.stevehetzel.com'));
    assert.ok(d.repos.has('stevehetzl/agent-console'));
    assert.equal(S.repos.get('me/app'), '/tmp/app');
    assert.deepEqual(settings({ BRIDGE_ORIGINS: 'https://a.test, https://b.test' }).origins, [
        'https://a.test',
        'https://b.test'
    ]);
    assert.throws(() => settings({ BRIDGE_REPOS: 'no-equals-sign' }), /owner\/name=path/);
});

test('refuse: only the owner over Tailscale, from an allowed origin', () => {
    const ok = { 'tailscale-user-login': 'Owner@Example.com', origin: 'https://console.stevehetzel.com' };
    assert.equal(refuse(ok, S), null);
    // No Origin (curl over the tailnet) is fine; the login still has to match
    assert.equal(refuse({ 'tailscale-user-login': 'owner@example.com' }, S), null);
    assert.equal(refuse({}, S), 'not a Tailscale request');
    assert.equal(refuse({ 'tailscale-user-login': 'someone@else.com' }, S), 'not the owner');
    assert.equal(refuse({ ...ok, origin: 'https://evil.example' }, S), 'origin not allowed');
    assert.equal(refuse(ok, settings({})), 'BRIDGE_OWNER is not set');
});

test('cors_headers only for allowed origins', () => {
    assert.equal(
        cors_headers('https://console.stevehetzel.com', S)['access-control-allow-origin'],
        'https://console.stevehetzel.com'
    );
    assert.equal(
        cors_headers('https://console.stevehetzel.com', S)['access-control-allow-private-network'],
        'true'
    );
    assert.deepEqual(cors_headers('https://evil.example', S), {});
    assert.deepEqual(cors_headers(undefined, S), {});
});

test('plan_request checks the repo, the prompt and the session id', () => {
    assert.deepEqual(plan_request({ repo: 'me/app', prompt: '  Add a thing  ' }, S), {
        repo: 'me/app',
        cwd: '/tmp/app',
        prompt: 'Add a thing',
        session_id: null
    });
    assert.equal(plan_request({ repo: 'me/app', prompt: 'x', session_id: ID }, S).session_id, ID);
    assert.throws(() => plan_request(null, S), /JSON object/);
    assert.throws(() => plan_request({ repo: '../etc', prompt: 'x' }, S), /owner\/name/);
    assert.throws(() => plan_request({ repo: 'me/other', prompt: 'x' }, S), /not one the bridge/);
    assert.throws(() => plan_request({ repo: 'me/app', prompt: '   ' }, S), /empty/);
    assert.throws(
        () => plan_request({ repo: 'me/app', prompt: 'x'.repeat(MAX_PROMPT + 1) }, S),
        /over/
    );
    assert.throws(
        () => plan_request({ repo: 'me/app', prompt: 'x', session_id: '--dangerously' }, S),
        /UUID/
    );
});

test('claude_args: read-only tools, nothing asked, no settings or MCP, resume when given', () => {
    const prompt = '- add assignees\n- --dangerously-skip-permissions';
    const args = claude_args({ prompt, session_id: null, repo: 'me/app' }, S, 'Plan {repo}.');
    const after = flag => args[args.indexOf(flag) + 1];
    assert.equal(args[0], '-p');
    // The prompt goes on stdin: never an argument, so a leading dash can't become an option
    assert.ok(!args.some(a => a.includes('add assignees')));
    assert.ok(!args.includes('--dangerously-skip-permissions'));
    assert.equal(after('--tools'), 'Read,Grep,Glob,Bash');
    assert.equal(after('--permission-mode'), 'dontAsk');
    assert.equal(after('--setting-sources'), '');
    assert.ok(args.includes('--strict-mcp-config'));
    assert.equal(after('--append-system-prompt'), 'Plan me/app.');
    for (const a of ALLOWED) assert.ok(args.includes(a), a);
    for (const d of DENIED) assert.ok(args.includes(d), d);
    // The file tools reach only the repo's checkout, never the rest of the Mac mini
    for (const t of ['Read', 'Grep', 'Glob']) assert.ok(!ALLOWED.includes(t), `bare ${t}`);
    assert.ok(ALLOWED.includes('Read(./**)'));
    // Bash is only allowed for listing and viewing issues
    assert.deepEqual(
        ALLOWED.filter(a => a.startsWith('Bash')),
        ['Bash(gh issue list:*)', 'Bash(gh issue view:*)']
    );
    assert.ok(!args.includes('--resume'));
    assert.ok(!args.includes('--model'));

    const resumed = claude_args({ prompt: 'more', session_id: ID, repo: 'me/app' }, { ...S, model: 'm' }, '');
    assert.equal(resumed[resumed.indexOf('--resume') + 1], ID);
    assert.equal(resumed[resumed.indexOf('--model') + 1], 'm');
});

test('stream_events turns Claude Code stream-json into the console events', () => {
    const line = o => JSON.stringify(o);
    assert.deepEqual(stream_events(line({ type: 'system', subtype: 'init', session_id: ID })), [
        { type: 'session', session_id: ID }
    ]);
    assert.deepEqual(
        stream_events(
            line({
                type: 'stream_event',
                event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hel' } }
            })
        ),
        [{ type: 'text', delta: 'Hel' }]
    );
    // Thinking and tool-input deltas aren't shown
    assert.deepEqual(
        stream_events(
            line({
                type: 'stream_event',
                event: { type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json: '{' } }
            })
        ),
        []
    );
    assert.deepEqual(
        stream_events(
            line({
                type: 'assistant',
                message: {
                    content: [
                        { type: 'text', text: 'x' },
                        { type: 'tool_use', name: 'Read', input: { file_path: '/r/AGENTS.md' } }
                    ]
                }
            })
        ),
        [{ type: 'tool', name: 'Read', detail: '/r/AGENTS.md' }]
    );
    assert.deepEqual(
        stream_events(line({ type: 'system', subtype: 'permission_denied', tool_name: 'Bash' })),
        [{ type: 'denied', name: 'Bash' }]
    );
    assert.deepEqual(
        stream_events(
            line({ type: 'result', subtype: 'success', is_error: false, result: 'Done', session_id: ID, total_cost_usd: 0.12 })
        ),
        [{ type: 'result', session_id: ID, text: 'Done', is_error: false, cost_usd: 0.12 }]
    );
    assert.deepEqual(stream_events('not json'), []);
    assert.deepEqual(stream_events(line({ type: 'rate_limit_event' })), []);
});

test('extract_drafts reads the last issue-drafts block and keeps only clean fields', () => {
    const text = [
        'Here is my plan.',
        '```issue-drafts',
        '[{"title":"Old","body":"x"}]',
        '```',
        'Revised:',
        '```issue-drafts',
        JSON.stringify([
            { repo: 'me/app', title: ' Add a table ', body: '## Context', labels: ['enhancement', 3, ' '] },
            { repo: '../bad', title: 'No repo', body: 'b' },
            { title: '', body: 'dropped: no title' },
            { title: 'Dropped: no body' }
        ]),
        '```'
    ].join('\n');
    assert.deepEqual(extract_drafts(text), [
        { repo: 'me/app', title: 'Add a table', body: '## Context', labels: ['enhancement'] },
        { repo: null, title: 'No repo', body: 'b', labels: [] }
    ]);
    assert.deepEqual(extract_drafts('no drafts here'), []);
    assert.deepEqual(extract_drafts('```issue-drafts\nnot json\n```'), []);
    assert.deepEqual(extract_drafts('```issue-drafts\n{"title":"x"}\n```'), []);
});

test('sse formats one event', () => {
    assert.equal(sse({ type: 'text', delta: 'hi' }), 'event: text\ndata: {"type":"text","delta":"hi"}\n\n');
});
