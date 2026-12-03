import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    activity_window,
    day_span,
    in_range,
    last_run_ms,
    median,
    overview,
    quiet_note,
    waterfall
} from '../lib/stats.mjs';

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

// #166: a quiet project's window ends at its last run
const DAY_MS = 24 * 3600 * 1000;
const at = ms => new Date(ms).toISOString();

test('activity_window: recent activity leaves the window at now', () => {
    const runs = [run(at(NOW - 3 * DAY_MS), 'implement', 'success', 1)];
    assert.deepEqual(activity_window(runs, { days: 30, now: NOW }), {
        end: NOW,
        moved: false,
        last: NOW - 3 * DAY_MS,
        now: NOW
    });
    // A run on the window's first UTC day still counts as recent
    const edge = [run('2026-10-30T00:30:00Z', 'review', 'success', 1)];
    assert.equal(activity_window(edge, { days: 30, now: NOW }).moved, false);
});

test('activity_window: a quiet project ends the window at its last run’s day', () => {
    const last = Date.parse('2026-09-29T10:00:00Z'); // 60 days before NOW
    const runs = [
        run(at(last), 'implement', 'success', 1),
        run('2026-09-20T10:00:00Z', 'review', 'success', 1)
    ];
    const w = activity_window(runs, { days: 30, now: NOW });
    assert.equal(w.moved, true);
    assert.equal(w.last, last);
    assert.equal(w.end, Date.parse('2026-09-30T00:00:00Z') - 1);
    // The overview over the moved window has both runs, its last day the last run's
    const o = overview(runs, { days: 30, now: w.end });
    assert.equal(o.totals.runs, 2);
    assert.equal(o.per_day.length, 30);
    assert.equal(o.per_day.at(-1).day, '2026-09-29');
    // Unmoved, the same project shows nothing
    assert.equal(overview(runs, { days: 30, now: NOW }).totals.runs, 0);
});

test('activity_window: no runs at all, and All, never move', () => {
    assert.deepEqual(activity_window([], { days: 30, now: NOW }), {
        end: NOW,
        moved: false,
        last: null,
        now: NOW
    });
    const runs = [run('2026-01-01T00:00:00Z', 'implement', 'success', 1)];
    assert.equal(activity_window(runs, { days: 0, now: NOW }).moved, false);
    assert.equal(last_run_ms([{ started_at: null }]), null);
});

test('activity_window: the range switcher on a quiet project', () => {
    const last = Date.parse('2026-07-01T10:00:00Z'); // 150 days before NOW
    const runs = [
        run(at(last), 'implement', 'success', 1),
        run(at(last - 5 * DAY_MS), 'review', 'success', 1), // in the 7 days up to the last run
        run(at(last - 20 * DAY_MS), 'review', 'success', 1), // in the 30
        run(at(last - 60 * DAY_MS), 'revise', 'success', 1) // in the 90
    ];
    const counts = [7, 30, 90].map(days => {
        const w = activity_window(runs, { days, now: NOW });
        assert.equal(w.moved, true);
        assert.equal(w.end, Date.parse('2026-07-02T00:00:00Z') - 1);
        return overview(runs, { days, now: w.end }).totals.runs;
    });
    assert.deepEqual(counts, [2, 3, 4]);
    assert.equal(
        quiet_note(activity_window(runs, { days: 30, now: NOW }), 30),
        'No agent runs since Jul 1; showing the 30 days before then.'
    );
    assert.equal(
        quiet_note(activity_window(runs, { days: 30, now: Date.parse('2027-02-01') }), 30),
        'No agent runs since Jul 1, 2026; showing the 30 days before then.'
    );
    assert.equal(quiet_note({ moved: false, last, now: NOW }, 30), null);
    // A shorter range can move while a longer one reaching the last run doesn't
    const later = Date.parse('2026-07-20T00:00:00Z');
    assert.equal(activity_window(runs, { days: 7, now: later }).moved, true);
    assert.equal(activity_window(runs, { days: 30, now: later }).moved, false);
});
