import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_OPEN, GROUP_KEYS, default_open, group_open, parse_groups, save_group } from '../lib/work-groups.mjs';

test('parse_groups: nothing saved or anything malformed gives every group its default', () => {
    for (const raw of [null, undefined, '', 'not json', '[]', '[false]', 'null', '3', '"x"', 'true']) {
        const saved = parse_groups(raw);
        assert.deepEqual(saved, {}, String(raw));
        assert.equal(group_open(saved, 'done'), false);
        for (const g of ['needs_you', 'in_progress', 'todo']) assert.equal(group_open(saved, g), true);
    }
});

test('default_open: Done closed, the other groups open, an unknown group open', () => {
    assert.deepEqual(Object.keys(DEFAULT_OPEN).sort(), [...GROUP_KEYS].sort());
    assert.equal(default_open('done'), false);
    assert.equal(default_open('backlog'), false);
    assert.equal(default_open('needs_you'), true);
    assert.equal(default_open('in_progress'), true);
    assert.equal(default_open('todo'), true);
    assert.equal(default_open('other'), true);
});

test('group_open: a saved choice wins over the default, which can be given', () => {
    assert.equal(group_open(parse_groups('{"done":true}'), 'done'), true);
    assert.equal(group_open(parse_groups('{"todo":false}'), 'todo'), false);
    assert.equal(group_open(parse_groups('{"todo":false}'), 'done'), false);
    // A later Done page renders Done open unless this browser closed it
    assert.equal(group_open({}, 'done', true), true);
    assert.equal(group_open({ done: false }, 'done', true), false);
    // Backlog (#160): closed until opened, then remembered
    assert.equal(group_open(parse_groups(null), 'backlog'), false);
    assert.equal(group_open(parse_groups(save_group(null, 'backlog', true)), 'backlog'), true);
});

test('parse_groups: keeps known groups with a boolean, drops the rest', () => {
    const saved = parse_groups(
        JSON.stringify({ done: false, todo: true, in_progress: 'no', needs_you: 0, old: false })
    );
    assert.deepEqual(saved, { done: false, todo: true });
    assert.equal(group_open(saved, 'done'), false);
    assert.equal(group_open(saved, 'todo'), true);
    assert.equal(group_open(saved, 'in_progress'), true);
    assert.equal(group_open(saved, 'needs_you'), true);
});

test('save_group: sets one group, keeps the others, repairs a corrupt value', () => {
    const once = save_group(null, 'done', false);
    assert.deepEqual(JSON.parse(once), { done: false });
    const twice = save_group(once, 'todo', false);
    assert.deepEqual(JSON.parse(twice), { done: false, todo: false });
    assert.deepEqual(JSON.parse(save_group(twice, 'done', true)), { done: true, todo: false });
    assert.deepEqual(JSON.parse(save_group('{bad', 'done', false)), { done: false });
    assert.deepEqual(JSON.parse(save_group(twice, 'unknown', false)), { done: false, todo: false });
});
