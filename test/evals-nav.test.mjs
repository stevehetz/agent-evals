import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    current_project,
    current_tab,
    parse_sort,
    picker_href,
    sort_href,
    sort_projects
} from '../lib/evals-nav.mjs';

test('current_project reads the slug of an Evals path', () => {
    assert.equal(current_project('/evals'), null);
    assert.equal(current_project('/evals/'), null);
    assert.equal(current_project('/evals/invokedb'), 'invokedb');
    assert.equal(current_project('/evals/invokedb/runs/42'), 'invokedb');
    assert.equal(current_project('/evals/my%20app/signal'), 'my app');
    assert.equal(current_project('/'), null);
    assert.equal(current_project('/about'), null);
});

test('current_tab keeps Runs for a run page and nothing for an overview', () => {
    assert.equal(current_tab('/evals'), '');
    assert.equal(current_tab('/evals/invokedb'), '');
    assert.equal(current_tab('/evals/invokedb/runs'), '/runs');
    assert.equal(current_tab('/evals/invokedb/runs/42'), '/runs');
    assert.equal(current_tab('/evals/invokedb/signal'), '/signal');
    assert.equal(current_tab('/evals/invokedb/judges'), '/judges');
    assert.equal(current_tab('/evals/invokedb/other'), '');
});

test('picker_href goes to the same tab of the chosen project, or All', () => {
    assert.equal(picker_href('/evals/invokedb/runs/42', 'dash'), '/evals/dash/runs');
    assert.equal(picker_href('/evals/invokedb/signal', 'dash'), '/evals/dash/signal');
    assert.equal(picker_href('/evals/invokedb/judges', 'dash'), '/evals/dash/judges');
    assert.equal(picker_href('/evals/invokedb', 'dash'), '/evals/dash');
    assert.equal(picker_href('/evals', 'dash'), '/evals/dash');
    assert.equal(picker_href('/evals/invokedb/judges', null), '/evals');
    assert.equal(picker_href('/evals', 'a b'), '/evals/a%20b');
});

test('parse_sort checks the column and defaults the direction', () => {
    assert.deepEqual(parse_sort(undefined, undefined), { key: null, dir: 'asc' });
    assert.deepEqual(parse_sort('bogus', 'desc'), { key: null, dir: 'asc' });
    assert.deepEqual(parse_sort('name', undefined), { key: 'name', dir: 'asc' });
    assert.deepEqual(parse_sort('cost', undefined), { key: 'cost', dir: 'desc' });
    assert.deepEqual(parse_sort('cost', 'asc'), { key: 'cost', dir: 'asc' });
    assert.deepEqual(parse_sort('cost', 'up'), { key: 'cost', dir: 'desc' });
});

test('sort_href flips the current column and starts others at their first direction', () => {
    const none = parse_sort(undefined, undefined);
    assert.equal(sort_href(none, 'runs'), '/evals?sort=runs&dir=desc');
    assert.equal(sort_href(none, 'repo'), '/evals?sort=repo&dir=asc');
    assert.equal(sort_href({ key: 'runs', dir: 'desc' }, 'runs'), '/evals?sort=runs&dir=asc');
    assert.equal(sort_href({ key: 'runs', dir: 'asc' }, 'runs'), '/evals?sort=runs&dir=desc');
});

test('sort_projects sorts numbers and text, missing values last, ties in order', () => {
    const rows = [
        { name: 'InvokeDB', runs: 10, success_rate: 0.5 },
        { name: 'agent-console', runs: 3, success_rate: null },
        { name: 'dash', runs: 10, success_rate: 0.9 }
    ];
    const names = (/** @type {typeof rows} */ r) => r.map(x => x.name);
    assert.deepEqual(names(sort_projects(rows, { key: null, dir: 'asc' })), [
        'InvokeDB',
        'agent-console',
        'dash'
    ]);
    assert.deepEqual(names(sort_projects(rows, { key: 'name', dir: 'asc' })), [
        'agent-console',
        'dash',
        'InvokeDB'
    ]);
    assert.deepEqual(names(sort_projects(rows, { key: 'runs', dir: 'desc' })), [
        'InvokeDB',
        'dash',
        'agent-console'
    ]);
    assert.deepEqual(names(sort_projects(rows, { key: 'success_rate', dir: 'asc' })), [
        'InvokeDB',
        'dash',
        'agent-console'
    ]);
    assert.deepEqual(names(sort_projects(rows, { key: 'success_rate', dir: 'desc' })), [
        'dash',
        'InvokeDB',
        'agent-console'
    ]);
    assert.notEqual(sort_projects(rows, { key: null, dir: 'asc' }), rows);
});
