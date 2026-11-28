import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    bucket_size,
    gaps,
    growth,
    percentile,
    time_to_signal,
    week_of
} from '../lib/time-to-signal.mjs';

const MIN = 60_000;
const NOW = Date.parse('2026-11-28T15:00:00Z');

/** A work item labelled at `start`, each later step `m` minutes after the one before. */
function item(start, m = {}, extra = {}) {
    const t0 = Date.parse(start);
    const iso = ms => new Date(ms).toISOString();
    const opened = t0 + (m.build ?? 30) * MIN;
    const ci = opened + (m.ci ?? 3) * MIN;
    const verdict = opened + (m.review ?? 2) * MIN;
    const merged = Math.max(ci, verdict) + (m.merge ?? 1) * MIN;
    const deployed = merged + (m.deploy ?? 4) * MIN;
    const e2e = deployed + (m.e2e ?? 2) * MIN;
    return {
        issue: 1,
        pr: 2,
        outcome: 'merged',
        labelled_at: iso(t0),
        pr_opened_at: iso(opened),
        first_ci_at: iso(ci),
        first_verdict_at: iso(verdict),
        merged_at: iso(merged),
        deployed_at: iso(deployed),
        e2e_at: iso(e2e),
        ...extra
    };
}

test('percentile interpolates between ranks', () => {
    assert.equal(percentile([], 50), null);
    assert.equal(percentile([5], 90), 5);
    assert.equal(percentile([1, 2, 3, 4], 50), 2.5);
    assert.equal(percentile([4, 1, 3, 2, 5], 50), 3, 'sorts first');
    assert.equal(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 90), 9.1);
    assert.equal(percentile([10, 20], 100), 20);
    assert.equal(percentile([10, 20, null, NaN], 0), 10, 'ignores what is not a number');
});

test('gaps: CI and review both from the PR opening, the merge from the later of the two', () => {
    const g = gaps(item('2026-11-28T10:00:00Z', { build: 30, ci: 3, review: 5, merge: 1 }));
    assert.equal(g.build, 30 * MIN);
    assert.equal(g.ci, 3 * MIN);
    assert.equal(g.review, 5 * MIN);
    assert.equal(g.merge, 1 * MIN, 'from the verdict, which came after CI');
    assert.equal(g.deploy, 4 * MIN);
    assert.equal(g.e2e, 2 * MIN);
    assert.equal(g.total, (30 + 5 + 1 + 4 + 2) * MIN);
});

test('gaps: missing steps are null, and dates out of order never go below zero', () => {
    const open = item(
        '2026-11-28T10:00:00Z',
        {},
        { merged_at: null, deployed_at: null, e2e_at: null }
    );
    const g = gaps(open);
    assert.equal(g.merge, null);
    assert.equal(g.deploy, null);
    assert.equal(g.e2e, null);
    assert.equal(g.total, null);
    assert.equal(g.ci, 3 * MIN);

    const skewed = item('2026-11-28T10:00:00Z', {}, { e2e_at: '2026-11-28T09:00:00Z' });
    assert.equal(gaps(skewed).e2e, 0);

    const old_format = item('2026-11-28T10:00:00Z', {}, { labelled_at: '2026-11-28 09:30:00 AM' });
    assert.equal(gaps(old_format).build, 60 * MIN, 'reads the old InvokeDB date format');
});

test('week_of is the UTC Monday; days up to four weeks, then weeks', () => {
    assert.equal(week_of(Date.parse('2026-11-28T23:00:00Z')), '2026-11-23'); // a Saturday
    assert.equal(week_of(Date.parse('2026-11-23T00:00:00Z')), '2026-11-23');
    assert.equal(week_of(Date.parse('2026-11-22T12:00:00Z')), '2026-11-16'); // a Sunday
    const day = 24 * 3600 * 1000;
    assert.equal(bucket_size(NOW - 28 * day, NOW), 'day');
    assert.equal(bucket_size(NOW - 29 * day, NOW), 'week');
});

test('time_to_signal: range, buckets, median and p90 per gap', () => {
    const items = [
        item('2026-11-28T10:00:00Z', { build: 10 }),
        item('2026-11-28T11:00:00Z', { build: 20 }),
        item('2026-11-27T10:00:00Z', { build: 40 }),
        item('2026-11-20T10:00:00Z', { build: 90 }),
        { pr: 9, labelled_at: null, pr_opened_at: null }
    ];
    const t = time_to_signal(items, { days: 2, now: NOW });
    assert.equal(t.items, 3);
    assert.equal(t.finished, 3);
    assert.equal(t.size, 'day');
    assert.deepEqual(
        t.buckets.map(b => [b.start, b.items, b.gaps.build.median]),
        [
            ['2026-11-27', 1, 40 * MIN],
            ['2026-11-28', 2, 15 * MIN]
        ]
    );
    assert.equal(t.overall.build.median, 20 * MIN);
    assert.equal(t.overall.build.p90, 36 * MIN);

    const all = time_to_signal(items, { days: 0, now: NOW });
    assert.equal(all.items, 4);
    assert.equal(all.buckets.length, 9, 'every day from the first item, empty ones too');
    assert.equal(all.buckets[1].items, 0);
    assert.equal(all.buckets[1].gaps.build.median, null);
});

test('time_to_signal: the slowest finished items first, at most ten', () => {
    const items = Array.from({ length: 12 }, (_, i) =>
        item('2026-11-28T08:00:00Z', { build: i * 10 }, { pr: 100 + i })
    );
    items.push(item('2026-11-28T08:00:00Z', { build: 999 }, { pr: 99, e2e_at: null }));
    const t = time_to_signal(items, { days: 7, now: NOW });
    assert.equal(t.slowest.length, 10);
    assert.equal(t.slowest[0].pr, 111);
    assert.equal(t.slowest[9].pr, 102);
    assert.ok(!t.slowest.some(s => s.pr === 99), 'an unfinished item has no total');
});

test('growth: the step whose median grew most between the last two buckets with items', () => {
    const b = (start, items, medians) => ({
        start,
        items,
        gaps: Object.fromEntries(
            ['build', 'ci', 'review', 'merge', 'deploy', 'e2e', 'total'].map(k => [
                k,
                { median: medians[k] ?? null }
            ])
        )
    });
    const g = growth([
        b('2026-11-25', 3, { build: 10, ci: 3, deploy: 4, total: 20 }),
        b('2026-11-26', 0, {}),
        b('2026-11-27', 2, { build: 8, ci: 9, deploy: 5, total: 30 })
    ]);
    assert.equal(g.previous, '2026-11-25');
    assert.equal(g.latest, '2026-11-27');
    assert.equal(g.changes.ci, 6);
    assert.equal(g.changes.build, -2);
    assert.equal(g.changes.review, null);
    assert.equal(g.grew, 'ci', 'a step, never the total');

    assert.equal(growth([b('2026-11-27', 2, { ci: 1 })]).grew, null);
    assert.equal(
        growth([b('2026-11-26', 1, { ci: 5 }), b('2026-11-27', 1, { ci: 4 })]).grew,
        null,
        'nothing grew'
    );
});
