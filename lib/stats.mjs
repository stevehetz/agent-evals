// Pure summaries of `runs` rows for the overview page. Dates are InvokeDB cells or ISO strings
// (lib/dates.mjs); days are UTC.

import { parse_db_date } from './dates.mjs';

const DAY = 24 * 3600 * 1000;

/** The agents in their fixed colour order (a colour follows its agent, never its rank). */
export const AGENTS = [
    'implement',
    'review',
    'revise',
    'repair',
    'resolve',
    'security-fix',
    'deps-update'
];

/** 'YYYY-MM-DD' (UTC) of a date. */
export function day_of(ms) {
    return new Date(ms).toISOString().slice(0, 10);
}

/** Runs started in the `days` days up to `now` (all of them when days is 0). */
export function in_range(runs, days, now = Date.now()) {
    if (!days) return runs;
    const from = Date.parse(day_of(now - (days - 1) * DAY));
    return runs.filter(r => parse_db_date(r.started_at) >= from);
}

/** Every UTC day from the first to the last, oldest first. */
export function day_span(first_ms, last_ms) {
    const out = [];
    for (let t = Date.parse(day_of(first_ms)); t <= last_ms; t += DAY) out.push(day_of(t));
    return out;
}

export function median(values) {
    const v = values.filter(x => typeof x === 'number' && Number.isFinite(x)).sort((a, b) => a - b);
    if (!v.length) return null;
    const mid = Math.floor(v.length / 2);
    return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

function sum(values) {
    return values.reduce((s, v) => s + (Number(v) || 0), 0);
}

function success_rate(runs) {
    const judged = runs.filter(r => r.outcome === 'success' || r.outcome === 'error');
    if (!judged.length) return null;
    return judged.filter(r => r.outcome === 'success').length / judged.length;
}

/**
 * The overview: totals, per day (runs by agent, cost) and per agent.
 * @param {object[]} runs `runs` rows
 * @param {{ days: number, now?: number, order?: string[] }} o `order`: the project's agents
 */
export function overview(runs, { days, now = Date.now(), order = AGENTS }) {
    const picked = in_range(runs, days, now);
    const times = picked.map(r => parse_db_date(r.started_at)).filter(Number.isFinite);
    const first = days ? now - (days - 1) * DAY : Math.min(...times, now);
    const day_list = day_span(first, now);
    const known = [...AGENTS.filter(a => order.includes(a)), ...order.filter(a => !AGENTS.includes(a))];
    const agents = known.filter(a => picked.some(r => r.agent === a));
    for (const r of picked) if (!agents.includes(r.agent)) agents.push(r.agent);

    const per_day = day_list.map(day => ({
        day,
        runs: Object.fromEntries(agents.map(a => [a, 0])),
        cost: 0
    }));
    const index = new Map(day_list.map((d, i) => [d, i]));
    for (const r of picked) {
        const i = index.get(day_of(parse_db_date(r.started_at)));
        if (i === undefined) continue;
        per_day[i].runs[r.agent] += 1;
        per_day[i].cost += Number(r.cost_usd) || 0;
    }

    const per_agent = agents.map(agent => {
        const mine = picked.filter(r => r.agent === agent);
        return {
            agent,
            runs: mine.length,
            success_rate: success_rate(mine),
            cost: sum(mine.map(r => r.cost_usd)),
            avg_cost: mine.length ? sum(mine.map(r => r.cost_usd)) / mine.length : null,
            median_turns: median(mine.map(r => Number(r.num_turns))),
            median_duration_ms: median(mine.map(r => Number(r.duration_ms)))
        };
    });

    return {
        totals: {
            runs: picked.length,
            cost: sum(picked.map(r => r.cost_usd)),
            success_rate: success_rate(picked),
            median_duration_ms: median(picked.map(r => Number(r.duration_ms)))
        },
        agents,
        per_day,
        per_agent
    };
}

/**
 * A run's spans laid out for a waterfall: the job's steps one after another (GitHub runs them
 * in order), each with its offset and width as fractions of the job. Offsets come from the
 * durations, since InvokeDB reads start times back only to the minute.
 */
export function waterfall(spans) {
    const job = spans.find(s => s.kind === 'job');
    const steps = spans
        .filter(s => s.kind !== 'job')
        .sort((a, b) => step_number(a.span_id) - step_number(b.span_id));
    const stepped = steps.reduce((t, s) => t + (Number(s.duration_ms) || 0), 0);
    const total = Math.max(Number(job?.duration_ms) || 0, stepped, 1);
    let at = 0;
    const rows = steps.map(s => {
        const ms = Number(s.duration_ms) || 0;
        const row = { ...s, offset: at / total, width: ms / total, offset_ms: at };
        at += ms;
        return row;
    });
    return { job, total_ms: total, rows };
}

function step_number(span_id) {
    const n = Number(String(span_id).split('.')[1]);
    return Number.isFinite(n) ? n : 0;
}
