import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ESCAPE_KINDS } from '../lib/escapes.mjs';
import { entries, GLOSSARY, GROUPS } from '../lib/glossary.ts';
import { GAPS } from '../lib/time-to-signal.mjs';

test('every term the issue lists is defined', () => {
    const needed = [
        'project', 'agent', 'run', 'trace', 'span', 'work_item', 'outcome', 'success_rate',
        'cost', 'median', 'p90', 'time_to_signal', 'escape', 'judge', 'score', 'pass_rate',
        'hand_label', 'agreement'
    ];
    for (const key of needed) assert.ok(GLOSSARY[key], key);
});

test('every gap and escape kind has its entry', () => {
    for (const g of GAPS) assert.ok(GLOSSARY[`gap_${g.key}`], g.key);
    for (const k of ESCAPE_KINDS) assert.ok(GLOSSARY[`escape_${k}`], k);
});

test('cost says it is the API-equivalent price, not a subscription bill', () => {
    assert.match(GLOSSARY.cost.definition, /API-equivalent/);
    assert.match(GLOSSARY.cost.definition, /not what a Claude subscription is billed/);
});

test('definitions are short, and every entry is in a group /about shows', () => {
    const shown = GROUPS.flatMap(g => entries(g).map(([key]) => key));
    assert.deepEqual(shown.sort(), Object.keys(GLOSSARY).sort());
    for (const [key, e] of Object.entries(GLOSSARY)) {
        assert.ok(e.term && e.definition, key);
        assert.ok(e.definition.length <= 220, `${key} is ${e.definition.length} characters`);
    }
});
