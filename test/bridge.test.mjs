import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    BASH_ALLOWED,
    DENIED,
    TITLE_MAX,
    begin_turn,
    conversation_list,
    conversation_title,
    is_conversation_id,
    new_conversation,
    parse_conversation,
    record_event,
    allowed_tools,
    draft_repos,
    repo_list,
    sync_commands,
    MAX_PROMPT,
    MAX_BODY,
    MAX_IMAGE_BYTES,
    base64_bytes,
    claude_args,
    claude_stdin,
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
    // Every turn runs in one empty folder, by default under the home folder
    assert.ok(d.workdir.endsWith('/.console-bridge/workspace'));
    assert.equal(settings({ BRIDGE_WORKDIR: '/tmp/w/' }).workdir, '/tmp/w');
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

test('plan_request checks the prompt and the session id; no repo (#63)', () => {
    const none = { images: [], session_id: null, conversation_id: null };
    assert.deepEqual(plan_request({ prompt: '  Add a thing  ' }), { prompt: 'Add a thing', ...none });
    // A repo sent anyway is ignored: Claude works it out, and can only read the bridge's repos
    assert.deepEqual(plan_request({ repo: '../etc', prompt: 'x' }), { prompt: 'x', ...none });
    assert.equal(plan_request({ prompt: 'x', session_id: ID }).session_id, ID);
    // A conversation to continue (#80), named by a UUID since it's a file name on the Mac
    assert.equal(plan_request({ prompt: 'x', conversation_id: ID }).conversation_id, ID);
    assert.throws(() => plan_request({ prompt: 'x', conversation_id: '../../.ssh/id' }), /UUID/);
    assert.throws(() => plan_request(null), /JSON object/);
    assert.throws(() => plan_request({ prompt: '   ' }), /empty/);
    assert.throws(() => plan_request({ prompt: 'x'.repeat(MAX_PROMPT + 1) }), /over/);
    assert.throws(() => plan_request({ prompt: 'x', session_id: '--dangerously' }), /UUID/);
});

test('plan_request checks images: types, base64, size, count; an empty prompt with images (#99)', () => {
    const png = { media_type: 'image/png', data: Buffer.from('a png').toString('base64') };
    assert.deepEqual(plan_request({ prompt: 'What is this?', images: [png] }).images, [png]);
    // Images only: the prompt may be empty
    const only = plan_request({ prompt: '  ', images: [png] });
    assert.equal(only.prompt, '');
    assert.equal(only.images.length, 1);
    for (const t of ['image/jpeg', 'image/gif', 'image/webp']) {
        assert.equal(plan_request({ images: [{ ...png, media_type: t }] }).images[0].media_type, t);
    }
    // Extra fields aren't kept
    assert.deepEqual(plan_request({ images: [{ ...png, name: 'x.png' }] }).images, [png]);
    assert.deepEqual(plan_request({ prompt: 'x', images: null }).images, []);
    assert.throws(() => plan_request({ prompt: 'x', images: 'abc' }), /array/);
    assert.throws(() => plan_request({ images: [] }), /empty/);
    assert.throws(() => plan_request({ images: [png, png, png, png, png] }), /at most 4/);
    assert.equal(plan_request({ images: [png, png, png, png] }).images.length, 4);
    assert.throws(() => plan_request({ images: [null] }), /media_type, data/);
    assert.throws(() => plan_request({ images: [{ ...png, media_type: 'image/svg+xml' }] }), /PNG, JPEG, GIF or WebP/);
    assert.throws(() => plan_request({ images: [{ media_type: 'image/png' }] }), /base64/);
    assert.throws(() => plan_request({ images: [{ ...png, data: `data:image/png;base64,${png.data}` }] }), /base64/);
    assert.throws(() => plan_request({ images: [{ ...png, data: 'abc' }] }), /base64/);
    assert.throws(() => plan_request({ images: [{ ...png, data: 'ab$=' }] }), /base64/);
    // 5 MB decoded is allowed, a byte more isn't
    const b64 = n => Buffer.alloc(n).toString('base64');
    assert.equal(base64_bytes(b64(MAX_IMAGE_BYTES)), MAX_IMAGE_BYTES);
    assert.equal(base64_bytes(b64(1)), 1);
    assert.equal(base64_bytes(b64(2)), 2);
    assert.equal(plan_request({ images: [{ ...png, data: b64(MAX_IMAGE_BYTES) }] }).images.length, 1);
    assert.throws(() => plan_request({ images: [{ ...png, data: b64(MAX_IMAGE_BYTES + 1) }] }), /over 5 MB/);
    // The body fits 4 images at the limit, and the longest prompt
    const body = JSON.stringify({
        prompt: '\u0001'.repeat(MAX_PROMPT),
        conversation_id: ID,
        images: Array(4).fill({ media_type: 'image/webp', data: b64(MAX_IMAGE_BYTES) })
    });
    assert.ok(Buffer.byteLength(body) <= MAX_BODY, `${Buffer.byteLength(body)} > ${MAX_BODY}`);
    assert.ok(MAX_BODY <= 29 * 1024 * 1024);
});

test('claude_stdin: the prompt as text, or with images one stream-json user message (#99)', () => {
    assert.equal(claude_stdin({ prompt: '- a list', images: [] }), '- a list');
    const img = { media_type: 'image/png', data: 'AAAA' };
    const line = claude_stdin({ prompt: 'What is this?', images: [img] });
    assert.ok(line.endsWith('\n'));
    assert.deepEqual(JSON.parse(line), {
        type: 'user',
        message: {
            role: 'user',
            content: [
                { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } },
                { type: 'text', text: 'What is this?' }
            ]
        }
    });
    // No empty text block when there's no prompt
    assert.deepEqual(JSON.parse(claude_stdin({ prompt: '', images: [img, img] })).message.content.map(b => b.type), [
        'image',
        'image'
    ]);
    // Only a turn with images reads stream-json; everything else in the command is the same
    const plain = claude_args({ prompt: 'x', images: [], session_id: ID }, S, '');
    const with_images = claude_args({ prompt: 'x', images: [img], session_id: ID }, S, '');
    assert.ok(!plain.includes('--input-format'));
    assert.equal(with_images[with_images.indexOf('--input-format') + 1], 'stream-json');
    assert.deepEqual(
        with_images.filter((a, i) => a !== '--input-format' && with_images[i - 1] !== '--input-format'),
        plain
    );
});

test('claude_args: read-only tools, nothing asked, no settings or MCP, resume when given', () => {
    const prompt = '- add assignees\n- --dangerously-skip-permissions';
    const args = claude_args({ prompt, session_id: null }, S, 'Plan in:\n{repos}');
    const after = flag => args[args.indexOf(flag) + 1];
    assert.equal(args[0], '-p');
    // The prompt goes on stdin: never an argument, so a leading dash can't become an option
    assert.ok(!args.some(a => a.includes('add assignees')));
    assert.ok(!args.includes('--dangerously-skip-permissions'));
    assert.equal(after('--tools'), 'Read,Grep,Glob,Bash');
    assert.equal(after('--permission-mode'), 'dontAsk');
    assert.equal(after('--setting-sources'), '');
    assert.ok(args.includes('--strict-mcp-config'));
    assert.equal(after('--append-system-prompt'), 'Plan in:\n- me/app: /tmp/app');
    const allowed = allowed_tools(S);
    for (const a of allowed) assert.ok(args.includes(a), a);
    for (const d of DENIED) assert.ok(args.includes(d), d);
    // The file tools reach only the repos' checkouts, by absolute path, never the rest of the
    // Mac mini; no bare tool and no relative rule
    assert.deepEqual(allowed.filter(a => !a.startsWith('Bash')), [
        'Read(//tmp/app/**)',
        'Grep(//tmp/app/**)',
        'Glob(//tmp/app/**)'
    ]);
    for (const t of ['Read', 'Grep', 'Glob']) assert.ok(!allowed.includes(t), `bare ${t}`);
    // Secret files are denied by absolute rules: relative ones match only the empty work folder
    for (const d of DENIED) assert.match(d, /^Read\(\/\/\*\*\//);
    // Bash is only allowed for listing and viewing issues
    assert.deepEqual(BASH_ALLOWED, ['Bash(gh issue list:*)', 'Bash(gh issue view:*)']);
    assert.deepEqual(
        allowed.filter(a => a.startsWith('Bash')),
        BASH_ALLOWED
    );
    assert.equal(repo_list(S), '- me/app: /tmp/app');
    assert.ok(!args.includes('--resume'));
    assert.ok(!args.includes('--model'));

    const resumed = claude_args({ prompt: 'more', session_id: ID }, { ...S, model: 'm' }, '');
    assert.equal(resumed[resumed.indexOf('--resume') + 1], ID);
    assert.equal(resumed[resumed.indexOf('--model') + 1], 'm');
});

test('the default repos are the bridge\'s own clones, workspace among them as notes (#103)', () => {
    const d = settings({ BRIDGE_OWNER: 'a@b.c', BRIDGE_MIRRORS: '/m/' });
    assert.equal(d.mirrors, '/m');
    assert.equal(d.sync_ms, 60_000);
    assert.equal(settings({ BRIDGE_SYNC_SECONDS: '1' }).sync_ms, 15_000);
    assert.ok(settings({}).mirrors.endsWith('/.console-bridge/repos'));
    assert.equal(d.repos.get('stevehetzl/invoke-db'), '/m/invoke-db');
    assert.equal(d.repos.get('stevehetzl/workspace'), '/m/workspace');
    // Never the owner's working checkouts in ~/dev
    for (const dir of d.repos.values()) assert.ok(!dir.includes('/dev/'), dir);
    // workspace is read, never drafted into
    assert.ok(!draft_repos(d).includes('stevehetzl/workspace'));
    assert.ok(draft_repos(d).includes('stevehetzl/dash'));
    assert.match(repo_list(d), /stevehetzl\/workspace: \/m\/workspace \(the owner's notes/);
});

test('sync_commands: clone a missing copy, reset an existing one, leave other folders alone', () => {
    const d = settings({ BRIDGE_MIRRORS: '/m' });
    assert.deepEqual(sync_commands('stevehetzl/dash', '/m/dash', d, false), [
        ['clone', '--quiet', '--depth', '1', '--single-branch', 'https://github.com/stevehetzl/dash.git', '/m/dash']
    ]);
    const update = sync_commands('stevehetzl/dash', '/m/dash', d, true);
    assert.deepEqual(update.map(a => a[2]), ['fetch', 'reset', 'clean']);
    assert.ok(update.every(a => a[0] === '-C' && a[1] === '/m/dash'));
    assert.ok(update[1].includes('origin/HEAD'));
    // A checkout outside the mirrors folder (someone's working copy) is never touched
    assert.deepEqual(sync_commands('me/app', '/Users/me/dev/app', d, true), []);
    assert.deepEqual(sync_commands('me/app', '/m/sub/app', d, true), []);
    assert.deepEqual(sync_commands('../x', '/m/x', d, true), []);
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
    // With the bridge's repos, a draft for any other repo has none
    assert.deepEqual(
        extract_drafts(text, ['me/other']).map(d => d.repo),
        [null, null]
    );
    assert.deepEqual(extract_drafts('no drafts here'), []);
    assert.deepEqual(extract_drafts('```issue-drafts\nnot json\n```'), []);
    assert.deepEqual(extract_drafts('```issue-drafts\n{"title":"x"}\n```'), []);
});

test('sse formats one event', () => {
    assert.equal(sse({ type: 'text', delta: 'hi' }), 'event: text\ndata: {"type":"text","delta":"hi"}\n\n');
});

test('settings: conversations are kept beside the work folder, not in it (#80)', () => {
    const d = settings({ BRIDGE_OWNER: 'a@b.c' });
    assert.ok(d.conversations.endsWith('/.console-bridge/conversations'));
    assert.ok(!d.conversations.startsWith(`${d.workdir}/`));
    assert.equal(settings({ BRIDGE_CONVERSATIONS: '/tmp/c/' }).conversations, '/tmp/c');
});

test('is_conversation_id: only a UUID names a conversation file', () => {
    assert.ok(is_conversation_id(ID));
    for (const bad of ['../x', `${ID}/..`, '', null, 3]) assert.equal(is_conversation_id(bad), false);
});

test('conversation_title: the first line of the first message, clipped', () => {
    assert.equal(conversation_title('\n  Add dark mode  \nand more'), 'Add dark mode');
    assert.equal(conversation_title('   '), 'Untitled');
    const long = conversation_title('x'.repeat(200));
    assert.equal(long.length, TITLE_MAX);
    assert.ok(long.endsWith('…'));
});

test('a conversation records its turns and session from the events (#80)', () => {
    const t0 = Date.parse('2026-11-29T10:00:00.000Z');
    let c = new_conversation(ID, t0);
    assert.deepEqual(c, {
        id: ID,
        title: '',
        created_at: '2026-11-29T10:00:00.000Z',
        updated_at: '2026-11-29T10:00:00.000Z',
        session_id: null,
        turns: []
    });
    c = begin_turn(c, 'Add dark mode\nplease', t0 + 1000);
    assert.equal(c.title, 'Add dark mode');
    assert.equal(c.updated_at, '2026-11-29T10:00:01.000Z');
    assert.deepEqual(
        c.turns.map(t => t.role),
        ['you', 'claude']
    );
    for (const e of [
        { type: 'conversation', id: ID },
        { type: 'session', session_id: 'S1' },
        { type: 'text', delta: 'Look' },
        { type: 'text', delta: 'ing' },
        { type: 'tool', name: 'Read', detail: '/a' },
        { type: 'denied', name: 'Bash' },
        { type: 'drafts', drafts: [{ repo: null, title: 'T', body: 'B', labels: [] }] },
        { type: 'result', session_id: 'S2', text: 'Done.', is_error: false, cost_usd: 0.01 }
    ]) {
        c = record_event(c, e);
    }
    const reply = c.turns[1];
    assert.equal(c.session_id, 'S2');
    assert.equal(reply.text, 'Done.');
    assert.deepEqual(reply.tools, ['Read /a', 'Bash: not allowed']);
    assert.equal(reply.drafts.length, 1);
    assert.equal(reply.cost_usd, 0.01);
    assert.equal(reply.error, null);
    // A second turn keeps the title, and an error lands on its own reply
    c = record_event(begin_turn(c, 'Also this', t0 + 5000), { type: 'error', message: 'Stopped.' });
    assert.equal(c.title, 'Add dark mode');
    assert.equal(c.turns.length, 4);
    assert.equal(c.turns[1].error, null);
    assert.equal(c.turns[3].error, 'Stopped.');
    // A message's images are kept as a count, never their data (#99); an image-only first
    // message gives the title
    const shot = begin_turn(new_conversation(ID, t0), '', t0, 2);
    assert.deepEqual(shot.turns[0], { role: 'you', text: '', images: 2, at: '2026-11-29T10:00:00.000Z' });
    assert.equal(shot.title, '2 screenshots');
    assert.ok(!('images' in c.turns[0]));
    // Nothing to record into before a turn begins
    const fresh = new_conversation(ID, t0);
    assert.equal(record_event(fresh, { type: 'text', delta: 'x' }), fresh);
});

test('parse_conversation reads a stored file back, or null', () => {
    const c = begin_turn(new_conversation(ID, 0), 'Hi', 0);
    assert.deepEqual(parse_conversation(JSON.stringify(c)), c);
    for (const bad of ['', '{"id', 'null', '{}', JSON.stringify({ ...c, id: 'x' }), JSON.stringify({ ...c, turns: 1 })]) {
        assert.equal(parse_conversation(bad), null);
    }
});

test('conversation_list: newest activity first, with titles and message counts', () => {
    const at = iso => Date.parse(iso);
    const a = begin_turn(new_conversation(ID, at('2026-11-27T10:00:00Z')), 'Old', at('2026-11-27T10:00:00Z'));
    const b = begin_turn(
        begin_turn(new_conversation('5b1f0c7e-9a1d-4c1e-8f0a-1b2c3d4e5f60', at('2026-11-28T10:00:00Z')), 'New', at('2026-11-28T10:00:00Z')),
        'More',
        at('2026-11-29T10:00:00Z')
    );
    const list = conversation_list([a, null, b]);
    assert.deepEqual(
        list.map(c => [c.title, c.messages, c.updated_at]),
        [
            ['New', 2, '2026-11-29T10:00:00.000Z'],
            ['Old', 1, '2026-11-27T10:00:00.000Z']
        ]
    );
    assert.equal(conversation_list([a, b], 1).length, 1);
});
