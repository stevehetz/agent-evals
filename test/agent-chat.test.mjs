import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    apply_event,
    composer_height,
    conversation_turns,
    conversation_when,
    parse_conversation_list,
    take_queued,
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
