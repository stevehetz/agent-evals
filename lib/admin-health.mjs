// The Admin page's rules (#79): whether each part that keeps the console running is alive, from
// what it leaves behind. Pure and tested (test/admin-health.test.mjs); the reads are in
// lib/data.ts (InvokeDB) and lib/github-live.ts (the collect workflow's runs), and the bridge
// is asked from the browser (components/bridge-health.tsx).
//
// Every check answers `{ status, ... }` with status `ok` (alive), `warn` (alive but behind, or
// skipped) or `down` (not working, or never seen).

import { parse_db_date } from './dates.mjs';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** The pinger calls every minute; it's alive when its last call is at most this old. */
export const PINGER_OK_MS = 2 * MINUTE;
/** The copy of the boards is current at most this old (the Work page's WAIT_AFTER_MS)… */
export const COPY_OK_MS = 2 * MINUTE;
/** …behind up to this old, and stale after. */
export const COPY_WARN_MS = 15 * MINUTE;
/** Collect runs hourly; a last run older than this means the schedule stopped. */
export const COLLECT_LATE_MS = 2 * HOUR + 15 * MINUTE;
/** The Anthropic Console workspace's monthly cap for the judges (AGENTS.md, #5). */
export const JUDGE_CAP_USD = 5;
/** Spend past this share of the cap is a warning. */
export const JUDGE_WARN_SHARE = 0.8;

/** The collect workflow's file, in this repo. */
export const COLLECT_WORKFLOW = 'collect.yml';
/** The step that does the collecting: skipped when the run found no InvokeDB key. */
export const COLLECT_STEP = 'Collect';

const num = v => Number(v) || 0;

/**
 * The Mac mini's pinger (#77), from `board_sync.pinged_at`.
 * @param {{ pinged_at?: number|null } | null | undefined} sync
 * @param {number} now
 * @returns {{ status: 'ok'|'down', at: number|null }}
 */
export function pinger_health(sync, now) {
    const at = num(sync?.pinged_at);
    if (!at) return { status: 'down', at: null };
    return { status: now - at <= PINGER_OK_MS ? 'ok' : 'down', at };
}

/**
 * The copy of the boards (#77), from `board_sync`: when GitHub was last read, how many rows it
 * gave, and the last refresh's error (cleared by the next one that works). An error makes it
 * `down`; otherwise its age decides.
 * @param {{ fetched_at?: number|null, rows?: number|null, error?: string|null } | null | undefined} sync
 * @param {number} now
 * @returns {{ status: 'ok'|'warn'|'down', at: number|null, rows: number, error: string }}
 */
export function copy_health(sync, now) {
    const at = num(sync?.fetched_at) || null;
    const rows = num(sync?.rows);
    const error = String(sync?.error || '').trim();
    let status = /** @type {'ok'|'warn'|'down'} */ ('down');
    if (at && !error) {
        const age = now - at;
        status = age <= COPY_OK_MS ? 'ok' : age <= COPY_WARN_MS ? 'warn' : 'down';
    }
    return { status, at, rows, error };
}

/**
 * @typedef {{ id: number, status: string, conclusion: string|null, created_at: string,
 *   updated_at?: string, html_url: string, event?: string }} WorkflowRun
 * @typedef {{ name: string, status?: string, conclusion: string|null }} Step
 */

/**
 * The hourly collect (#6), from its workflow's runs (newest first) and the steps of the newest
 * finished one. A run that failed is `down`; one whose Collect step was skipped (no InvokeDB
 * key, so it collected nothing) or that's over two hours old is `warn`.
 * @param {WorkflowRun[]} runs
 * @param {Step[] | null} steps the newest finished run's steps, null when not read
 * @param {number} now
 */
export function collect_health(runs, steps, now) {
    const sorted = [...(runs || [])].sort(
        (a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)
    );
    const running = sorted.find(r => r.status !== 'completed') ?? null;
    const last = sorted.find(r => r.status === 'completed') ?? null;
    const last_ok = sorted.find(r => r.status === 'completed' && r.conclusion === 'success') ?? null;
    const collect_step = (steps || []).find(s => s.name === COLLECT_STEP) ?? null;
    const skipped = !!last && last.conclusion === 'success' && collect_step?.conclusion === 'skipped';
    const at = last ? Date.parse(last.updated_at || last.created_at) : null;

    /** @type {'ok'|'warn'|'down'} */
    let status;
    let note;
    if (!last) {
        status = 'down';
        note = 'No finished run.';
    } else if (last.conclusion !== 'success') {
        status = 'down';
        note = `The last run ended ${last.conclusion || 'without a result'}.`;
    } else if (skipped) {
        status = 'warn';
        note = 'The last run skipped collecting: INVOKEDB_API_KEY isn’t in the repo secrets.';
    } else if (at !== null && now - at > COLLECT_LATE_MS) {
        status = 'warn';
        note = 'No run in the last two hours: the schedule may have stopped.';
    } else {
        status = 'ok';
        note = null;
    }
    return {
        status,
        note,
        at,
        conclusion: last ? (skipped ? 'skipped' : last.conclusion) : null,
        url: last?.html_url ?? null,
        last_ok_at: last_ok ? Date.parse(last_ok.updated_at || last_ok.created_at) : null,
        running: running ? { url: running.html_url, since: Date.parse(running.created_at) } : null
    };
}

/** The UTC month `now` falls in, as `[start, end)` in milliseconds. */
export function month_of(now) {
    const d = new Date(now);
    const start = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
    const end = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
    return [start, end];
}

/**
 * The LLM judges (#5), from `eval_results` (every project's): when one last judged, and this
 * UTC month's spend against the workspace's cap. Spend past JUDGE_WARN_SHARE of the cap is
 * `warn`, at the cap `down` (the API refuses calls then). Not judging lately isn't a fault:
 * they only run when an agent PR finishes.
 * @param {{ judged_at?: string|null, cost_usd?: number|null }[]} results
 * @param {number} now
 */
export function judges_health(results, now) {
    const [start, end] = month_of(now);
    let last = NaN;
    let spend = 0;
    let count = 0;
    for (const r of results || []) {
        const at = parse_db_date(r.judged_at);
        if (!Number.isFinite(at)) continue;
        if (!Number.isFinite(last) || at > last) last = at;
        if (at >= start && at < end) {
            spend += num(r.cost_usd);
            count++;
        }
    }
    const share = spend / JUDGE_CAP_USD;
    /** @type {'ok'|'warn'|'down'} */
    const status = share >= 1 ? 'down' : share >= JUDGE_WARN_SHARE ? 'warn' : 'ok';
    return {
        status,
        at: Number.isFinite(last) ? last : null,
        month_usd: Math.round(spend * 10_000) / 10_000,
        month_count: count,
        cap_usd: JUDGE_CAP_USD
    };
}

/**
 * Every check at once, for the Admin page: each input is what was read (null when the read
 * failed, so that part shows as unknown).
 * @param {{
 *   sync: Parameters<typeof copy_health>[0] | undefined,
 *   judged: Parameters<typeof judges_health>[0] | null,
 *   collect: { runs: WorkflowRun[], steps: Step[] | null } | null
 * }} read `sync` is undefined when board_sync couldn't be read (null when there's no row)
 * @param {number} [now]
 */
export function admin_health({ sync, judged, collect }, now = Date.now()) {
    const have_sync = sync !== undefined;
    return {
        now,
        pinger: have_sync ? pinger_health(sync, now) : null,
        copy: have_sync ? copy_health(sync, now) : null,
        collect: collect ? collect_health(collect.runs, collect.steps, now) : null,
        judges: judged ? judges_health(judged, now) : null
    };
}

/** A status's badge: its word and tone (the Work page's `label tone-*` classes). */
export const STATUS_BADGES = {
    ok: { label: 'OK', tone: 'good' },
    warn: { label: 'Behind', tone: 'owner' },
    down: { label: 'Down', tone: 'critical' },
    unknown: { label: 'Unknown', tone: 'muted' },
    checking: { label: 'Checking…', tone: 'muted' }
};
