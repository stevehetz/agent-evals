import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    diff_live,
    fetch_live,
    LIVE_MAX_AGE_MS,
    live_from_rows,
    live_rows,
    mergeable_of,
    META_KEY,
    NO_LIVE
} from '../lib/live-copy.mjs';
import { elapsed } from '../lib/pipeline-stage.mjs';

const NOW = Date.parse('2026-11-29T10:10:00Z');
const live = {
    enabled: true,
    runs: [
        {
            repo: 'o/a',
            id: 12_345_678_901,
            agent: 'implement',
            status: 'in_progress',
            started_at: '2026-11-29T10:08:00Z',
            url: 'https://github.com/o/a/actions/runs/1',
            pr: null,
            issue: 81
        },
        { repo: 'o/b', id: 2, agent: 'review', status: 'queued', started_at: null, url: '', pr: 3, issue: null }
    ],
    prs: {
        'o/a': {
            4: { number: 4, head: '4-x', labels: ['agent-pr', 'hold'], ci: 'pending', mergeable: 'conflicting' }
        },
        'o/b': { 3: { number: 3, head: '3-y', labels: [], ci: null, mergeable: null } }
    },
    failed: ['o/c']
};

test('live_rows → live_from_rows gives back what was read', () => {
    const rows = live_rows(live, NOW - 5_000);
    assert.equal(rows.filter(r => r.key === META_KEY).length, 1);
    assert.equal(new Set(rows.map(r => r.key)).size, rows.length);
    // Every cell is a plain string or number (InvokeDB's string and number columns)
    for (const r of rows) for (const v of Object.values(r)) assert.ok(v === null || ['string', 'number'].includes(typeof v));
    // InvokeDB hands numbers back as they went in; empty strings for missing text
    assert.deepEqual(live_from_rows(rows, NOW), live);
});

test('live_from_rows: no copy, or one older than LIVE_MAX_AGE_MS, is no live data (stages from labels)', () => {
    assert.deepEqual(live_from_rows([], NOW), NO_LIVE);
    const rows = live_rows(live, NOW - LIVE_MAX_AGE_MS - 1);
    assert.deepEqual(live_from_rows(rows, NOW), NO_LIVE);
    assert.equal(live_from_rows(rows, NOW - 1).enabled, true);
});

test('live_from_rows: a run\'s duration ticks from its start, not from the copy', () => {
    const rows = live_rows(live, NOW - 60_000);
    const run = live_from_rows(rows, NOW).runs[0];
    assert.equal(elapsed(run.started_at, NOW), '2m');
    assert.equal(elapsed(run.started_at, NOW + 60_000), '3m');
});

test('live_from_rows: a key stored twice counts once', () => {
    const rows = live_rows(live, NOW);
    const twice = [...rows, { ...rows.find(r => r.kind === 'run') }];
    assert.equal(live_from_rows(twice, NOW).runs.length, 2);
});

test('diff_live: inserts the new, updates only changed fields, removes the gone and duplicates', () => {
    const stored = [
        { _id: '1', key: META_KEY, kind: 'meta', fetched_at: 1, error: '' },
        { _id: '2', key: 'pr:o/a:4', kind: 'pr', repo: 'o/a', number: 4, head: '4-x', labels: 'agent-pr', ci: 'pending' },
        { _id: '3', key: 'run:o/a:9', kind: 'run', repo: 'o/a', number: 9 },
        { _id: '4', key: 'pr:o/a:4', kind: 'pr' }
    ];
    const fresh = [
        { key: META_KEY, kind: 'meta', fetched_at: 2, error: '' },
        { key: 'pr:o/a:4', kind: 'pr', repo: 'o/a', number: 4, head: '4-x', labels: 'agent-pr', ci: 'success' },
        { key: 'run:o/a:10', kind: 'run', repo: 'o/a', number: 10 }
    ];
    const { insert, update, remove } = diff_live(stored, fresh);
    assert.deepEqual(insert.map(r => r.key), ['run:o/a:10']);
    assert.deepEqual(update, [
        { _id: '1', fetched_at: 2 },
        { _id: '2', ci: 'success' }
    ]);
    assert.deepEqual(remove.sort(), ['3', '4']);
    // Nothing changed: nothing to write
    const same = diff_live(fresh.map((r, i) => ({ _id: String(i), ...r })), fresh);
    assert.deepEqual(same, { insert: [], update: [], remove: [] });
});

test('fetch_live: reads whether each PR waiting on the owner merges cleanly (#175)', async () => {
    const asked = [];
    const pulls = [
        { number: 1, head: { ref: '1-a' }, labels: [{ name: 'hold' }, { name: 'review-ok' }] },
        { number: 2, head: { ref: '2-b' }, labels: [{ name: 'needs-owner' }] },
        { number: 3, head: { ref: '3-c' }, labels: [{ name: 'hold' }] },
        { number: 4, head: { ref: '4-d' }, labels: [{ name: 'hold' }] },
        { number: 5, head: { ref: '5-e' }, labels: [{ name: 'agent-pr' }] }
    ];
    const full = { 1: { mergeable: false }, 2: { mergeable: true }, 3: { mergeable: null } };
    const gh = {
        json: async path => {
            asked.push(path);
            if (path.includes('/actions/runs')) return { workflow_runs: [] };
            if (path.endsWith('/pulls?state=open&per_page=100')) return pulls;
            const n = Number(path.split('/').pop());
            if (!full[n]) throw new Error('HTTP 500');
            return full[n];
        }
    };
    const got = await fetch_live(gh, ['o/a']);
    assert.deepEqual(got.failed, []);
    const m = Object.fromEntries(Object.values(got.prs['o/a']).map(p => [p.number, p.mergeable]));
    // false → conflicting, true → clean; still computing, a failed read, and a PR not waiting
    // on the owner (never asked) → unknown
    assert.deepEqual(m, { 1: 'conflicting', 2: 'clean', 3: null, 4: null, 5: null });
    assert.ok(!asked.includes('/repos/o/a/pulls/5'));
});

test('mergeable_of: GitHub\'s mergeable as stored', () => {
    assert.equal(mergeable_of(true), 'clean');
    assert.equal(mergeable_of(false), 'conflicting');
    assert.equal(mergeable_of(null), null);
    assert.equal(mergeable_of(undefined), null);
});
