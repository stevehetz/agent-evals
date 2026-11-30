import assert from 'node:assert/strict';
import { test } from 'node:test';
import { created_key, find_created, parse_created, save_created, CREATED_MAX } from '../lib/draft-created.mjs';

const made = { repo: 'o/r', number: 7, url: 'https://github.com/o/r/issues/7', existing: false };

test('created_key: conversation, repo and title; none without a conversation', () => {
    assert.equal(created_key('c1', 'o/r', 'T'), JSON.stringify(['c1', 'o/r', 'T']));
    assert.notEqual(created_key('c1', 'o/r', 'T'), created_key('c2', 'o/r', 'T'));
    assert.notEqual(created_key('c1', 'o/r', 'T'), created_key('c1', 'o/s', 'T'));
    assert.equal(created_key('c1', null, 'T'), JSON.stringify(['c1', '', 'T']));
    assert.equal(created_key(null, 'o/r', 'T'), null);
    assert.equal(created_key('', 'o/r', 'T'), null);
});

test('save_created then find_created: only the same conversation, repo and title', () => {
    const list = save_created([], 'c1', 'o/r', 'T', made, 'See o/r#6');
    assert.deepEqual(find_created(list, 'c1', 'o/r', 'T'), {
        key: created_key('c1', 'o/r', 'T'),
        ...made,
        body: 'See o/r#6'
    });
    assert.equal(find_created(list, 'c2', 'o/r', 'T'), null);
    assert.equal(find_created(list, 'c1', 'o/r', 'Other'), null);
    assert.equal(find_created(list, 'c1', 'o/s', 'T'), null);
    assert.equal(find_created(list, null, 'o/r', 'T'), null);
});

test('save_created: no conversation keeps the list as it was', () => {
    const list = save_created([], 'c1', 'o/r', 'A', made, '');
    assert.equal(save_created(list, null, 'o/r', 'B', made, ''), list);
});

test('save_created: newest first, replaces the same key, capped', () => {
    let list = save_created([], 'c', 'o/r', 'A', made, '');
    list = save_created(list, 'c', 'o/r', 'B', { ...made, number: 8 }, '');
    list = save_created(list, 'c', 'o/r', 'A', { ...made, number: 9, existing: true }, '');
    assert.equal(list.length, 2);
    assert.equal(list[0].number, 9);
    assert.equal(list[0].existing, true);
    assert.equal(list[1].number, 8);

    let big = [];
    for (let i = 0; i < CREATED_MAX + 5; i++) big = save_created(big, 'c', 'o/r', `T${i}`, made, '');
    assert.equal(big.length, CREATED_MAX);
    assert.ok(find_created(big, 'c', 'o/r', `T${CREATED_MAX + 4}`));
    assert.equal(find_created(big, 'c', 'o/r', 'T0'), null);
    assert.equal(save_created(big, 'c', 'o/r', 'x', made, '', 3).length, 3);
});

test('parse_created: round trip, and malformed text or entries left out', () => {
    const list = save_created([], 'c', 'o/r', 'A', made, 'b');
    assert.deepEqual(parse_created(JSON.stringify(list)), list);
    assert.deepEqual(parse_created(''), []);
    assert.deepEqual(parse_created(null), []);
    assert.deepEqual(parse_created('{not json'), []);
    assert.deepEqual(parse_created('{"a":1}'), []);
    assert.deepEqual(parse_created(JSON.stringify([null, 3, { key: 'k' }, ...list])), list);
});
