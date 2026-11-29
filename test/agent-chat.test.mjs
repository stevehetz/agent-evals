import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    COMMANDS,
    add_part,
    apply_event,
    composer_height,
    conversation_turns,
    conversation_when,
    history_list,
    parse_conversation_list,
    recall_step,
    remember,
    slash_command,
    slash_matches,
    take_queued,
    unqueue
} from '../lib/agent-chat.mjs';

const empty = { role: 'claude', text: '', parts: [], drafts: [], done: false };

test('apply_event builds a reply from the bridge events, text and steps in the order they ran', () => {
    let t = apply_event(empty, { type: 'text', delta: 'Hel' });
    t = apply_event(t, { type: 'text', delta: 'lo' });
    t = apply_event(t, { type: 'tool', name: 'Read', detail: '/a.md' });
    t = apply_event(t, { type: 'denied', name: 'Bash' });
    t = apply_event(t, { type: 'text', delta: 'Found it.' });
    t = apply_event(t, { type: 'drafts', drafts: [{ repo: null, title: 'x', body: '', labels: [] }] });
    assert.equal(t.text, 'HelloFound it.');
    assert.deepEqual(t.parts, [
        { kind: 'text', text: 'Hello' },
        { kind: 'step', text: 'Read /a.md' },
        { kind: 'step', text: 'Bash: not allowed' },
        { kind: 'text', text: 'Found it.' }
    ]);
    assert.equal(t.drafts.length, 1);
    // The result's text replaces the streamed text, not the parts; an error result says so
    t = apply_event(t, { type: 'result', text: 'Hello there', is_error: true });
    assert.equal(t.text, 'Hello there');
    assert.equal(t.parts.length, 4);
    assert.equal(t.error, 'Claude stopped with an error');
    // A result whose text never streamed shows it, after the steps
    const quiet = apply_event(apply_event(empty, { type: 'tool', name: 'Grep', detail: 'x' }), {
        type: 'result',
        text: 'Done.'
    });
    assert.deepEqual(quiet.parts, [
        { kind: 'step', text: 'Grep x' },
        { kind: 'text', text: 'Done.' }
    ]);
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
                parts: [{ kind: 'step', text: 'Read /a' }, { kind: 'text', text: 'Drafted.' }, { kind: 'html', text: 'x' }, 3],
                drafts: [{ repo: 'me/app', title: 'T', body: 'B', labels: ['bug', 1] }, { title: 2 }],
                error: null
            },
            { role: 'system', text: 'x' },
            null
        ]
    });
    assert.deepEqual(turns, [
        { role: 'you', text: 'Add a thing', parts: [], drafts: [], done: true },
        {
            role: 'claude',
            text: 'Drafted.',
            parts: [
                { kind: 'step', text: 'Read /a' },
                { kind: 'text', text: 'Drafted.' }
            ],
            drafts: [{ repo: 'me/app', title: 'T', body: 'B', labels: ['bug'] }],
            done: true
        }
    ]);
    assert.equal(conversation_turns({ turns: [{ role: 'claude', text: '', error: 'Stopped.' }] })[0].error, 'Stopped.');
    assert.deepEqual(conversation_turns(null), []);
    // A reply kept before there were parts shows its steps, then its text
    assert.deepEqual(conversation_turns({ turns: [{ role: 'claude', text: 'Hi', tools: ['Read /a', 2] }] })[0].parts, [
        { kind: 'step', text: 'Read /a' },
        { kind: 'text', text: 'Hi' }
    ]);
});

test('add_part joins text to text and keeps steps apart', () => {
    let p = add_part([], 'text', 'a');
    p = add_part(p, 'text', 'b');
    p = add_part(p, 'step', 'Read /x');
    p = add_part(p, 'step', 'Read /y');
    p = add_part(p, 'text', '');
    assert.deepEqual(p, [
        { kind: 'text', text: 'ab' },
        { kind: 'step', text: 'Read /x' },
        { kind: 'step', text: 'Read /y' }
    ]);
});

test('history_list: this conversation first, newest first, then the older ones, each once', () => {
    assert.deepEqual(history_list(['one', 'two'], ['two', 'old', ' ', 'older']), ['two', 'one', 'old', 'older']);
    assert.deepEqual(history_list([], []), []);
});

test('remember keeps the newest first, once each, up to the limit', () => {
    assert.deepEqual(remember(['a', 'b'], ' b '), ['b', 'a']);
    assert.deepEqual(remember(['a', 'b', 'c'], 'd', 3), ['d', 'a', 'b']);
    assert.deepEqual(remember(['a', 3], ''), ['a']);
});

test('recall_step: ↑ goes back through the list, ↓ comes forward and then empties the box', () => {
    const list = ['newest', 'older'];
    assert.deepEqual(recall_step(list, -1, true), { index: 0, text: 'newest' });
    assert.deepEqual(recall_step(list, 0, true), { index: 1, text: 'older' });
    assert.deepEqual(recall_step(list, 1, true), { index: 1, text: null });
    assert.deepEqual(recall_step(list, 1, false), { index: 0, text: 'newest' });
    assert.deepEqual(recall_step(list, 0, false), { index: -1, text: '' });
    assert.deepEqual(recall_step(list, -1, false), { index: -1, text: null });
    assert.deepEqual(recall_step([], -1, true), { index: -1, text: null });
});

test('slash commands: `/` lists them, a whole command runs, anything more is a message', () => {
    assert.deepEqual(
        slash_matches('/').map(c => c.name),
        COMMANDS.map(c => c.name)
    );
    assert.deepEqual(
        slash_matches('/RE').map(c => c.name),
        ['/resume']
    );
    assert.deepEqual(slash_matches('/x'), []);
    assert.deepEqual(slash_matches('/new thing'), []);
    assert.deepEqual(slash_matches('/src/app.ts'), []);
    assert.deepEqual(slash_matches(''), []);
    assert.equal(slash_command(' /clear '), '/clear');
    assert.equal(slash_command('/new'), '/new');
    assert.equal(slash_command('/resume'), '/resume');
    assert.equal(slash_command('/new conversation please'), null);
    assert.equal(slash_command('Add /new route'), null);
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
