import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    apply_event,
    composer_height,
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
    assert.deepEqual(take_queued([]), { prompt: '', rest: [] });
    assert.deepEqual(take_queued(['one']), { prompt: 'one', rest: [] });
    assert.deepEqual(take_queued(['one', 'two', 'three']), { prompt: 'one\n\ntwo\n\nthree', rest: [] });
    // Over the limit, the rest waits for the turn after
    assert.deepEqual(take_queued(['aaaa', 'bbbb', 'cc'], 10), { prompt: 'aaaa\n\nbbbb', rest: ['cc'] });
    // The first always goes, even alone over the limit
    assert.deepEqual(take_queued(['a'.repeat(12), 'b'], 10), { prompt: 'a'.repeat(12), rest: ['b'] });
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
