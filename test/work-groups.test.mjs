import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GROUP_KEYS, group_open, parse_groups, save_group } from '../lib/work-groups.mjs';

test('parse_groups: nothing saved or anything malformed gives every group open', () => {
    for (const raw of [null, undefined, '', 'not json', '[]', '[false]', 'null', '3', '"x"', 'true']) {
        const saved = parse_groups(raw);
        assert.deepEqual(saved, {}, String(raw));
        for (const g of GROUP_KEYS) assert.equal(group_open(saved, g), true);
    }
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
