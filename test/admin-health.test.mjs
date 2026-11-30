import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    admin_health,
    collect_health,
    copy_health,
    judges_health,
    month_of,
    pinger_health,
    STATUS_BADGES
} from '../lib/admin-health.mjs';

const NOW = Date.UTC(2026, 10, 29, 12, 0, 0);
const MIN = 60_000;

test('the pinger is alive within two minutes of its last call', () => {
    assert.deepEqual(pinger_health({ pinged_at: NOW - 90_000 }, NOW), { status: 'ok', at: NOW - 90_000 });
    assert.equal(pinger_health({ pinged_at: NOW - 3 * MIN }, NOW).status, 'down');
    assert.deepEqual(pinger_health({ pinged_at: 0 }, NOW), { status: 'down', at: null });
    assert.deepEqual(pinger_health(null, NOW), { status: 'down', at: null });
});

test('the boards copy: its age decides, and an error makes it down', () => {
    const ok = copy_health({ fetched_at: NOW - MIN, rows: 120, error: '' }, NOW);
    assert.deepEqual(ok, { status: 'ok', at: NOW - MIN, rows: 120, error: '' });
    assert.equal(copy_health({ fetched_at: NOW - 10 * MIN, rows: 1 }, NOW).status, 'warn');
    assert.equal(copy_health({ fetched_at: NOW - 20 * MIN, rows: 1 }, NOW).status, 'down');
    const failed = copy_health({ fetched_at: NOW - MIN, rows: 5, error: 'HTTP 502' }, NOW);
    assert.equal(failed.status, 'down');
    assert.equal(failed.error, 'HTTP 502');
    assert.deepEqual(copy_health(null, NOW), { status: 'down', at: null, rows: 0, error: '' });
});

const run = (id, mins_ago, conclusion, status = 'completed') => ({
    id,
    status,
    conclusion,
    created_at: new Date(NOW - mins_ago * MIN).toISOString(),
    updated_at: new Date(NOW - mins_ago * MIN + MIN).toISOString(),
    html_url: `https://github.com/o/r/actions/runs/${id}`
});

test('collect: the newest finished run decides', () => {
    const runs = [run(1, 120, 'success'), run(2, 60, 'success')];
    const ok = collect_health(runs, [{ name: 'Collect', conclusion: 'success' }], NOW);
    assert.equal(ok.status, 'ok');
    assert.equal(ok.url, 'https://github.com/o/r/actions/runs/2');
    assert.equal(ok.at, NOW - 59 * MIN);
    assert.equal(ok.last_ok_at, NOW - 59 * MIN);
    assert.equal(ok.running, null);

    const failed = collect_health([run(1, 120, 'success'), run(2, 60, 'failure')], null, NOW);
    assert.equal(failed.status, 'down');
    assert.equal(failed.conclusion, 'failure');
    assert.equal(failed.last_ok_at, NOW - 119 * MIN);
});

test('collect: a run that skipped collecting is a warning', () => {
    const h = collect_health([run(2, 30, 'success')], [
        { name: 'Check the secrets', conclusion: 'success' },
        { name: 'Collect', conclusion: 'skipped' }
    ], NOW);
    assert.equal(h.status, 'warn');
    assert.equal(h.conclusion, 'skipped');
    assert.match(h.note, /INVOKEDB_API_KEY/);
});

test('collect: late, running, or never run', () => {
    assert.equal(collect_health([run(1, 180, 'success')], [], NOW).status, 'warn');
    const going = collect_health([run(1, 60, 'success'), run(2, 2, null, 'in_progress')], [], NOW);
    assert.equal(going.status, 'ok');
    assert.deepEqual(going.running, { url: 'https://github.com/o/r/actions/runs/2', since: NOW - 2 * MIN });
    const none = collect_health([], null, NOW);
    assert.equal(none.status, 'down');
    assert.equal(none.at, null);
});

test('month_of is the UTC month', () => {
    assert.deepEqual(month_of(NOW), [Date.UTC(2026, 10, 1), Date.UTC(2026, 11, 1)]);
    assert.deepEqual(month_of(Date.UTC(2026, 11, 31, 23)), [Date.UTC(2026, 11, 1), Date.UTC(2027, 0, 1)]);
});

test('judges: the last judgment and this month’s spend against the cap', () => {
    const results = [
        { judged_at: '2026-10-31T23:00:00.000Z', cost_usd: 1 },
        { judged_at: '2026-11-02T10:00:00.000Z', cost_usd: 0.002 },
        { judged_at: '2026-11-28 09:15:00 AM', cost_usd: 0.003 },
        { judged_at: '2026-11-10T10:00:00.000Z', cost_usd: null },
        { judged_at: null, cost_usd: 3 }
    ];
    const h = judges_health(results, NOW);
    assert.equal(h.status, 'ok');
    assert.equal(h.at, Date.UTC(2026, 10, 28, 9, 15));
    assert.equal(h.month_usd, 0.005);
    assert.equal(h.month_count, 3);
    assert.equal(h.cap_usd, 5);

    assert.equal(judges_health([{ judged_at: '2026-11-03T00:00:00Z', cost_usd: 4.2 }], NOW).status, 'warn');
    assert.equal(judges_health([{ judged_at: '2026-11-03T00:00:00Z', cost_usd: 5 }], NOW).status, 'down');
    assert.deepEqual(judges_health([], NOW), { status: 'ok', at: null, month_usd: 0, month_count: 0, cap_usd: 5 });
});

test('admin_health: a part whose read failed is null; no board_sync row is down', () => {
    const none = admin_health({ sync: undefined, judged: null, collect: null }, NOW);
    assert.deepEqual(none, { now: NOW, pinger: null, copy: null, collect: null, judges: null });
    const all = admin_health(
        { sync: null, judged: [], collect: { runs: [run(1, 10, 'success')], steps: null } },
        NOW
    );
    assert.equal(all.pinger.status, 'down');
    assert.equal(all.copy.status, 'down');
    assert.equal(all.collect.status, 'ok');
    assert.equal(all.judges.status, 'ok');
});

test('every status has a badge with a word', () => {
    for (const s of ['ok', 'warn', 'down', 'unknown', 'checking']) assert.ok(STATUS_BADGES[s].label, s);
});
