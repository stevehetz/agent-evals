import { test } from 'node:test';
import assert from 'node:assert/strict';
import { day_span, in_range, median, overview, waterfall } from '../lib/stats.mjs';

const NOW = Date.parse('2026-11-28T15:00:00Z');
const run = (started_at, agent, outcome, cost_usd, extra = {}) => ({
    started_at,
    agent,
    outcome,
    cost_usd,
    num_turns: 10,
    duration_ms: 60000,
    ...extra
});

const RUNS = [
    run('2026-11-28 12:01:00 PM', 'implement', 'success', 1.5),
    run('2026-11-28 01:00:00 AM', 'review', 'success', 0.5),
    run('2026-11-27 11:59:00 PM', 'implement', 'error', 2),
    run('2026-11-27 10:00:00 AM', 'review', 'cancelled', null),
    run('2026-11-20 10:00:00 AM', 'repair', 'success', 1)
];

test('in_range keeps whole UTC days', () => {
    assert.equal(in_range(RUNS, 1, NOW).length, 2);
    assert.equal(in_range(RUNS, 2, NOW).length, 4);
    assert.equal(in_range(RUNS, 0, NOW).length, 5);
});

test('overview: totals, days and agents in their fixed order', () => {
    const o = overview(RUNS, { days: 2, now: NOW });
    assert.deepEqual(o.agents, ['implement', 'review']);
    assert.equal(o.totals.runs, 4);
    assert.equal(o.totals.cost, 4);
    assert.equal(o.totals.success_rate, 2 / 3, 'cancelled runs are left out of the rate');
    assert.deepEqual(
        o.per_day.map(d => [d.day, d.runs.implement, d.runs.review, d.cost]),
        [
            ['2026-11-27', 1, 1, 2],
            ['2026-11-28', 1, 1, 2]
        ]
    );
    const impl = o.per_agent.find(a => a.agent === 'implement');
    assert.equal(impl.success_rate, 0.5);
    assert.equal(impl.avg_cost, 1.75);
});

test('overview of all time starts at the first run', () => {
    const o = overview(RUNS, { days: 0, now: NOW });
    assert.equal(o.per_day[0].day, '2026-11-20');
    assert.equal(o.per_day.length, 9);
    assert.deepEqual(o.agents, ['implement', 'review', 'repair']);
});

test('median and day_span', () => {
    assert.equal(median([3, 1, 2]), 2);
    assert.equal(median([4, 1, 3, 2]), 2.5);
    assert.equal(median([null, NaN]), null);
    assert.deepEqual(day_span(Date.parse('2026-11-27T23:00:00Z'), Date.parse('2026-11-28T01:00:00Z')), [
        '2026-11-27',
        '2026-11-28'
    ]);
});

test('waterfall lays steps end to end in step order', () => {
    const w = waterfall([
        { span_id: '9.7', kind: 'llm', duration_ms: 6000 },
        { span_id: '9', kind: 'job', duration_ms: 10000 },
        { span_id: '9.1', kind: 'step', duration_ms: 2000 },
        { span_id: '9.10', kind: 'step', duration_ms: 1000 }
    ]);
    assert.equal(w.total_ms, 10000);
    assert.deepEqual(
        w.rows.map(r => [r.span_id, r.offset, r.width]),
        [
            ['9.1', 0, 0.2],
            ['9.7', 0.2, 0.6],
            ['9.10', 0.8, 0.1]
        ]
    );
});
