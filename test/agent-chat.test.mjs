import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    apply_event,
    check_images,
    composer_height,
    data_url_image,
    image_src,
    IMAGE_TYPES,
    MAX_IMAGE_BYTES,
    MAX_IMAGES,
    screenshots,
    conversation_turns,
    conversation_when,
    history_entries,
    history_step,
    parse_conversation_list,
    parse_slash,
    remember,
    slash_menu,
    SLASH_COMMANDS,
    take_queued,
    turn_parts,
    unqueue
} from '../lib/agent-chat.mjs';

const empty = { role: 'claude', text: '', tools: [], drafts: [], done: false };

test('apply_event builds a reply from the bridge events', () => {
    let t = apply_event(empty, { type: 'text', delta: 'Hel' });
    t = apply_event(t, { type: 'text', delta: 'lo' });
    t = apply_event(t, { type: 'tool', name: 'Read', detail: '/a.md' });
    t = apply_event(t, { type: 'denied', name: 'Bash' });
    t = apply_event(t, { type: 'drafts', drafts: [{ repo: null, title: 'x', body: '', labels: [] }] });
    assert.equal(t.text, 'Hello');
    assert.deepEqual(t.tools, ['Read /a.md', 'Bash: not allowed']);
    assert.equal(t.drafts.length, 1);
    // The result's text replaces the streamed text; an error result says so
    t = apply_event(t, { type: 'result', text: 'Hello there', is_error: true });
    assert.equal(t.text, 'Hello there');
    assert.equal(t.error, 'Claude stopped with an error');
    assert.equal(apply_event(empty, { type: 'error', message: 'boom' }).error, 'boom');
    // Events about the conversation leave the reply alone
    assert.equal(apply_event(empty, { type: 'conversation', id: 'x' }), empty);
    assert.equal(apply_event(empty, { type: 'session', session_id: 'x' }), empty);
});

test('conversation_turns: a stored conversation as done turns, malformed parts dropped', () => {
    const turns = conversation_turns({
        turns: [
            { role: 'you', text: 'Add a thing', at: '2026-11-29T10:00:00.000Z' },
            {
                role: 'claude',
                text: 'Drafted.',
                tools: ['Read /a', 3],
                drafts: [{ repo: 'me/app', title: 'T', body: 'B', labels: ['bug', 1] }, { title: 2 }],
                error: null
            },
            { role: 'system', text: 'x' },
            null
        ]
    });
    assert.deepEqual(turns, [
        { role: 'you', text: 'Add a thing', tools: [], drafts: [], done: true },
        {
            role: 'claude',
            text: 'Drafted.',
            tools: ['Read /a'],
            drafts: [{ repo: 'me/app', title: 'T', body: 'B', labels: ['bug'] }],
            done: true
        }
    ]);
    assert.equal(conversation_turns({ turns: [{ role: 'claude', text: '', error: 'Stopped.' }] })[0].error, 'Stopped.');
    assert.deepEqual(conversation_turns(null), []);
});

test('take_queued sends what was typed meanwhile as one turn, as much as fits', () => {
    const q = (...texts) => texts.map(text => ({ text, images: [] }));
    assert.deepEqual(take_queued([]), { prompt: '', images: [], rest: [] });
    assert.deepEqual(take_queued(q('one')), { prompt: 'one', images: [], rest: [] });
    assert.deepEqual(take_queued(q('one', 'two', 'three')), { prompt: 'one\n\ntwo\n\nthree', images: [], rest: [] });
    // Over the limit, the rest waits for the turn after
    assert.deepEqual(take_queued(q('aaaa', 'bbbb', 'cc'), 10), { prompt: 'aaaa\n\nbbbb', images: [], rest: q('cc') });
    // The first always goes, even alone over the limit
    assert.deepEqual(take_queued(q('a'.repeat(12), 'b'), 10), { prompt: 'a'.repeat(12), images: [], rest: q('b') });
});

test('take_queued combines the queued screenshots, at most 4 a turn (#99)', () => {
    const img = n => ({ media_type: 'image/png', data: `AA${n}A` });
    const queue = [
        { text: 'one', images: [img(1), img(2)] },
        { text: '', images: [img(3)] },
        { text: 'three', images: [img(4)] },
        { text: 'four', images: [img(5)] }
    ];
    const first = take_queued(queue);
    assert.equal(first.prompt, 'one\n\nthree');
    assert.deepEqual(first.images, [img(1), img(2), img(3), img(4)]);
    assert.deepEqual(first.rest, [queue[3]]);
    // An image-only message after an image-only one leaves the prompt empty
    assert.deepEqual(take_queued([{ text: '', images: [img(1)] }, { text: '', images: [img(2)] }]), {
        prompt: '',
        images: [img(1), img(2)],
        rest: []
    });
});

test('check_images: allowed types, 5 MB each, 4 a message, with a reason for the rest (#99)', () => {
    const f = (type, size = 1000, name = 'shot.png') => ({ type, size, name });
    const ok = check_images(0, [f('image/png'), f('image/jpeg'), f('image/gif'), f('image/webp')]);
    assert.equal(ok.take.length, 4);
    assert.equal(ok.error, null);
    const bad = check_images(0, [f('application/pdf', 10, 'a.pdf'), f('image/svg+xml', 10, 'b.svg')]);
    assert.deepEqual(bad.take, []);
    assert.match(bad.error, /a\.pdf isn’t a PNG, JPEG, GIF or WebP image/);
    assert.match(bad.error, /b\.svg/);
    assert.equal(check_images(0, [f('image/png', MAX_IMAGE_BYTES)]).take.length, 1);
    const big = check_images(0, [f('image/png', MAX_IMAGE_BYTES + 1, 'big.png')]);
    assert.deepEqual(big.take, []);
    assert.match(big.error, /big\.png is over 5 MB/);
    // Three attached already: one more fits
    const more = check_images(3, [f('image/png'), f('image/png')]);
    assert.equal(more.take.length, 1);
    assert.match(more.error, new RegExp(`At most ${MAX_IMAGES} screenshots a message; 1 left out`));
    assert.match(check_images(0, [f('', 1, '')]).error, /That file/);
});

test('data_url_image reads a data URL as { media_type, data }; image_src turns it back', () => {
    assert.deepEqual(data_url_image('data:image/png;base64,iVBORw0K'), { media_type: 'image/png', data: 'iVBORw0K' });
    assert.deepEqual(data_url_image('data:image/WEBP;base64,AAAA'), { media_type: 'image/webp', data: 'AAAA' });
    for (const bad of ['', 'data:image/svg+xml;base64,AAAA', 'data:image/png,raw', 'data:image/png;base64,', null]) {
        assert.equal(data_url_image(bad), null);
    }
    assert.equal(image_src({ media_type: 'image/png', data: 'AAAA' }), 'data:image/png;base64,AAAA');
    assert.equal(screenshots(1), '1 screenshot');
    assert.equal(screenshots(3), '3 screenshots');
});

test('conversation_turns: a stored message keeps how many screenshots it had (#99)', () => {
    const [you, claude, bad] = conversation_turns({
        turns: [
            { role: 'you', text: '', images: 2 },
            { role: 'claude', text: 'A login page.', images: 3 },
            { role: 'you', text: 'x', images: 'many' }
        ]
    });
    assert.equal(you.image_count, 2);
    assert.ok(!('image_count' in claude));
    assert.ok(!('image_count' in bad));
});

test('unqueue takes one queued message out', () => {
    assert.deepEqual(unqueue(['a', 'b', 'c'], 1), ['a', 'c']);
    assert.deepEqual(unqueue(['a'], 5), ['a']);
});

test('composer_height grows from 2 lines to 10, then scrolls', () => {
    // 20px lines, 8px of padding
    assert.deepEqual(composer_height(28, 20, 8), { height: 48, scroll: false });
    assert.deepEqual(composer_height(108, 20, 8), { height: 108, scroll: false });
    assert.deepEqual(composer_height(208, 20, 8), { height: 208, scroll: false });
    assert.deepEqual(composer_height(400, 20, 8), { height: 208, scroll: true });
    assert.deepEqual(composer_height(100.4, 20.3, 8), { height: 101, scroll: false });
    assert.deepEqual(composer_height(NaN, 20, 8), { height: 48, scroll: false });
});

test('parse_conversation_list keeps well-formed entries', () => {
    assert.deepEqual(
        parse_conversation_list({
            conversations: [
                { id: 'a', title: 'Fix it', updated_at: '2026-11-29T10:00:00.000Z', messages: 3 },
                { id: 'b', title: '', updated_at: '2026-11-28T10:00:00.000Z' },
                { id: 3, updated_at: 'x' },
                null
            ]
        }),
        [
            { id: 'a', title: 'Fix it', updated_at: '2026-11-29T10:00:00.000Z', messages: 3 },
            { id: 'b', title: 'Untitled', updated_at: '2026-11-28T10:00:00.000Z', messages: 0 }
        ]
    );
    assert.deepEqual(parse_conversation_list(null), []);
});

test('conversation_when: recent ones by how long ago, older ones by day and time', () => {
    const now = Date.parse('2026-11-29T12:00:00.000Z');
    assert.equal(conversation_when('2026-11-29T11:59:30.000Z', now), 'just now');
    assert.equal(conversation_when('2026-11-29T11:55:00.000Z', now), '5 min ago');
    assert.equal(conversation_when('2026-11-29T09:00:00.000Z', now), '3 h ago');
    assert.equal(conversation_when('2026-11-27T14:05:00.000Z', now, 'UTC'), 'Nov 27, 14:05');
    assert.equal(conversation_when('not a date', now), '');
});

test('apply_event keeps the steps and the text in the order they streamed (#84)', () => {
    let t = empty;
    for (const e of [
        { type: 'text', delta: 'Let me ' },
        { type: 'text', delta: 'look.' },
        { type: 'tool', name: 'Read', detail: 'agent-console/AGENTS.md' },
        { type: 'tool', name: 'Grep', detail: '"agent-button"' },
        { type: 'text', delta: 'Found it.' },
        { type: 'denied', name: 'Bash' },
        { type: 'result', text: 'Found it.' }
    ]) {
        t = apply_event(t, e);
    }
    assert.deepEqual(t.parts, [
        { kind: 'text', text: 'Let me look.' },
        { kind: 'step', text: 'Read agent-console/AGENTS.md' },
        { kind: 'step', text: 'Grep "agent-button"' },
        { kind: 'text', text: 'Found it.' },
        { kind: 'step', text: 'Bash: not allowed' }
    ]);
    // A result's text shows only when none streamed
    const read = apply_event(empty, { type: 'tool', name: 'Read', detail: '' });
    assert.deepEqual(apply_event(read, { type: 'result', text: 'Done' }).parts, [
        { kind: 'step', text: 'Read' },
        { kind: 'text', text: 'Done' }
    ]);
});

test('turn_parts: streamed parts in order; a stored turn its steps, then its text', () => {
    const streamed = {
        ...empty,
        parts: [
            { kind: 'text', text: 'Hi' },
            { kind: 'step', text: 'Read a' },
            { kind: 'text', text: 'x```issue-drafts\n[]```' }
        ]
    };
    assert.deepEqual(
        turn_parts(streamed, s => s.replace(/```issue-drafts[\s\S]*/, '')),
        [
            { kind: 'text', text: 'Hi' },
            { kind: 'step', text: 'Read a' },
            { kind: 'text', text: 'x' }
        ]
    );
    const stored = { ...empty, text: 'Answer', tools: ['Read a', 'Grep b'], done: true };
    assert.deepEqual(turn_parts(stored), [
        { kind: 'step', text: 'Read a' },
        { kind: 'step', text: 'Grep b' },
        { kind: 'text', text: 'Answer' }
    ]);
    // A text left empty (only the draft block) isn't shown
    assert.deepEqual(
        turn_parts({ ...empty, text: 'drafts' }, () => ''),
        []
    );
});

test('remember keeps sent messages newest first, once each, up to a limit', () => {
    assert.deepEqual(remember([], ' hi '), ['hi']);
    assert.deepEqual(remember(['b', 'a'], 'a'), ['a', 'b']);
    assert.deepEqual(remember(['a'], '  '), ['a']);
    assert.deepEqual(remember(['c', 'b', 'a'], 'd', 3), ['d', 'c', 'b']);
});

test('history_entries: this conversation newest first, then the older ones, each once', () => {
    const turns = [
        { role: 'you', text: 'first' },
        { role: 'claude', text: 'ok' },
        { role: 'you', text: 'second' }
    ];
    assert.deepEqual(history_entries(turns, ['second', 'older', 'first', 'oldest']), [
        'second',
        'first',
        'older',
        'oldest'
    ]);
    assert.deepEqual(history_entries([], []), []);
});

test('history_step: ↑ in an empty box walks back, ↓ forward, then back to an empty box', () => {
    const h = ['newest', 'older', 'oldest'];
    let s = history_step(h, -1, 'ArrowUp', '');
    assert.deepEqual(s, { index: 0, text: 'newest' });
    s = history_step(h, s.index, 'ArrowUp', s.text);
    assert.deepEqual(s, { index: 1, text: 'older' });
    s = history_step(h, s.index, 'ArrowUp', s.text);
    assert.deepEqual(s, { index: 2, text: 'oldest' });
    // At the oldest it stays
    assert.deepEqual(history_step(h, 2, 'ArrowUp', 'oldest'), { index: 2, text: 'oldest' });
    assert.deepEqual(history_step(h, 2, 'ArrowDown', 'oldest'), { index: 1, text: 'older' });
    assert.deepEqual(history_step(h, 0, 'ArrowDown', 'newest'), { index: -1, text: '' });
    // The box's own keys: text the owner typed (or changed), ↓ when not browsing, no history
    assert.equal(history_step(h, -1, 'ArrowUp', 'typing'), null);
    assert.equal(history_step(h, 1, 'ArrowUp', 'older, edited'), null);
    assert.equal(history_step(h, -1, 'ArrowDown', ''), null);
    assert.equal(history_step([], -1, 'ArrowUp', ''), null);
    assert.equal(history_step(h, -1, 'Enter', ''), null);
});

test('slash commands: / lists them, a known one runs, another /word is unknown', () => {
    assert.deepEqual(
        slash_menu('/').map(c => c.name),
        SLASH_COMMANDS.map(c => c.name)
    );
    assert.deepEqual(
        slash_menu('/re').map(c => c.name),
        ['resume']
    );
    assert.deepEqual(
        slash_menu('/N').map(c => c.name),
        ['new']
    );
    assert.deepEqual(slash_menu('/x'), []);
    assert.deepEqual(slash_menu('/new please'), []);
    assert.deepEqual(slash_menu('hello'), []);
    assert.deepEqual(parse_slash('/new'), { command: 'new' });
    assert.deepEqual(parse_slash(' /Resume '), { command: 'resume' });
    assert.deepEqual(parse_slash('/clear'), { command: 'clear' });
    assert.deepEqual(parse_slash('/help'), { unknown: 'help' });
    // A message that starts with a path, or has words after the command, is a message
    assert.equal(parse_slash('/etc/hosts is wrong'), null);
    assert.equal(parse_slash('/new thing'), null);
    assert.equal(parse_slash('new'), null);
});

test('the panel checks screenshots by the bridge’s own limits (#99)', async () => {
    const bridge = await import('../bridge/lib.mjs');
    assert.deepEqual(IMAGE_TYPES, bridge.IMAGE_TYPES);
    assert.equal(MAX_IMAGES, bridge.MAX_IMAGES);
    assert.equal(MAX_IMAGE_BYTES, bridge.MAX_IMAGE_BYTES);
});
