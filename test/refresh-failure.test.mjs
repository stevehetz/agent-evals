import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boards_error_kind } from '../lib/boards-fetch.mjs';
import { invokedb_error } from '../lib/invokedb.mjs';
import { refresh_note, retry_once, service_of, what_to_show } from '../lib/refresh-failure.mjs';

test('retry_once returns the first good answer without waiting', async () => {
    const waits = [];
    const got = await retry_once(async () => 7, { sleep: async ms => void waits.push(ms) });
    assert.equal(got, 7);
    assert.deepEqual(waits, []);
});

test('retry_once tries a failed read once more after the wait', async () => {
    const waits = [];
    let calls = 0;
    const got = await retry_once(
        async () => {
            if (++calls === 1) throw new Error('fetch failed');
            return 'rows';
        },
        { wait_ms: 1000, sleep: async ms => void waits.push(ms) }
    );
    assert.equal(got, 'rows');
    assert.equal(calls, 2);
    assert.deepEqual(waits, [1000]);
});

test('retry_once throws the second error when both reads fail', async () => {
    let calls = 0;
    await assert.rejects(
        retry_once(
            async () => {
                throw new Error(`fail ${++calls}`);
            },
            { sleep: async () => {} }
        ),
        /fail 2/
    );
    assert.equal(calls, 2);
});

test('what_to_show keeps the last boards on a failed refresh, the card only with none', () => {
    assert.equal(what_to_show({ failed: false, has_kept: false }), 'content');
    assert.equal(what_to_show({ failed: false, has_kept: true }), 'content');
    assert.equal(what_to_show({ failed: true, has_kept: true }), 'kept');
    assert.equal(what_to_show({ failed: true, has_kept: false }), 'card');
});

test('InvokeDB errors are told from GitHub ones', () => {
    const refused = invokedb_error('query board_items: fetch failed', new Error('ECONNREFUSED'));
    assert.equal(refused.message, 'query board_items: fetch failed');
    assert.equal(boards_error_kind(refused), 'invokedb');
    assert.equal(boards_error_kind(invokedb_error('query board_sync: HTTP 502 Bad Gateway')), 'invokedb');
    // An InvokeDB error saying "rate limit" is still InvokeDB's
    assert.equal(boards_error_kind(invokedb_error('query board_items: HTTP 429 rate limit')), 'invokedb');
    assert.equal(boards_error_kind(new Error('GET /repos/a/b: HTTP 502')), 'error');
    assert.equal(service_of('invokedb'), 'InvokeDB');
    assert.equal(service_of('error'), 'GitHub');
    assert.equal(service_of('rate_limit'), 'GitHub');
});

test('refresh_note names the service, when it failed and how old the copy shown is', () => {
    const failed_at = Date.UTC(2026, 10, 30, 21, 2, 21);
    const fetched_at = Date.UTC(2026, 10, 30, 21, 1, 5);
    assert.equal(
        refresh_note({ failed_at, fetched_at, kind: 'invokedb' }, { time_zone: 'UTC' }),
        'Couldn’t read InvokeDB at 21:02, showing the copy from 21:01; retrying'
    );
    assert.equal(
        refresh_note({ failed_at, fetched_at: 0, kind: 'error' }, { time_zone: 'UTC' }),
        'Couldn’t read GitHub at 21:02, showing the copy already here; retrying'
    );
});
