// The Judges page's numbers (#5): each judge's pass rate and mean score, pass rates by week of
// the merge, and every judgment (#168), filtered, sorted and paged from the URL. Pure; only
// results of a judge's current version count, so a new rubric starts a fresh record.

import { page_of } from './boards.mjs';
import { parse_db_date } from './dates.mjs';
import { JUDGES } from './judges.mjs';
import { week_of } from './time-to-signal.mjs';

const is_set = v => v === 0 || v === 1;

/**
 * How a result counts (#162): 'failed' when its judge failed it outright (a Done-when item not
 * met, out of scope, quality below 3: `passed` 0), 'partly' when it passed with a Done-when
 * item only partly met, 'passed', or null with no score. The Judges page's lists and counts
 * both come from it, so they match.
 *
 * @param {Record<string, any>} r an eval_results row
 * @returns {'failed' | 'partly' | 'passed' | null}
 */
export function judgment_kind(r) {
    if (!is_set(r.passed)) return null;
    if (r.passed === 0) return 'failed';
    const items = parse_details(r.details)?.items;
    return Array.isArray(items) && items.some(i => i?.verdict === 'partly') ? 'partly' : 'passed';
}
/**
 * The results of each judge's current version.
 *
 * @param {Array<Record<string, any>>} results
 * @param {Array<Record<string, any>>} [judges]
 * @returns {Array<Record<string, any>>}
 */
export function current_results(results, judges = JUDGES) {
    const version = Object.fromEntries(judges.map(j => [j.judge, j.version]));
    return results.filter(r => version[r.judge] !== undefined && r.judge_version === version[r.judge]);
}

/**
 * Everything the Judges page shows. `results`: eval_results rows; `items`: work items (for the
 * merge week and the issue).
 *
 * @param {Array<Record<string, any>>} results
 * @param {Array<Record<string, any>>} items
 * @param {{ judges?: Array<Record<string, any>> }} [options]
 */
export function eval_summary(results, items, { judges = JUDGES } = {}) {
    const current = current_results(results, judges);
    const item_by_pr = new Map(items.map(i => [i.pr, i]));

    const per_judge = judges.map(j => {
        const mine = current.filter(r => r.judge === j.judge);
        const decided = mine.filter(r => is_set(r.passed));
        const passed = decided.filter(r => r.passed === 1).length;
        const partly = decided.filter(r => judgment_kind(r) === 'partly').length;
        const scores = mine.map(r => r.score).filter(s => typeof s === 'number');
        return {
            judge: j.judge,
            label: j.label,
            question: j.question,
            version: j.version,
            judged: mine.length,
            decided: decided.length,
            passed,
            failed: decided.length - passed,
            partly,
            no_score: mine.length - decided.length,
            pass_rate: decided.length ? passed / decided.length : null,
            mean_score: scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : null
        };
    });

    // Pass rate per judge by the week the PR merged (or opened, for a closed one)
    const weeks = new Map();
    for (const r of current) {
        if (!is_set(r.passed)) continue;
        const item = item_by_pr.get(r.pr);
        const ms = parse_db_date(item?.merged_at ?? item?.pr_opened_at);
        if (!Number.isFinite(ms)) continue;
        const week = week_of(ms);
        if (!weeks.has(week)) weeks.set(week, {});
        const cell = (weeks.get(week)[r.judge] ??= { passed: 0, decided: 0 });
        cell.decided++;
        cell.passed += r.passed;
    }
    const by_week = [...weeks.keys()]
        .sort()
        .map(week => ({
            week,
            judges: Object.fromEntries(
                judges.map(j => {
                    const c = weeks.get(week)[j.judge];
                    return [j.judge, c ? { ...c, rate: c.passed / c.decided } : null];
                })
            )
        }));

    // Every judgment (#168): `kind` as judgment_kind ('none' with no score), `at` the PR's merge
    // (or opening, for a closed one) in ms, or null
    const judgments = current.map(r => {
        const item = item_by_pr.get(r.pr);
        const at = parse_db_date(item?.merged_at ?? item?.pr_opened_at);
        return {
            pr: r.pr,
            issue: item?.issue ?? null,
            judge: r.judge,
            label: judges.find(j => j.judge === r.judge)?.label ?? r.judge,
            kind: judgment_kind(r) ?? 'none',
            at: Number.isFinite(at) ? at : null,
            score: typeof r.score === 'number' ? r.score : null,
            reasoning: r.reasoning,
            details: parse_details(r.details)
        };
    });

    const prs = new Set(current.map(r => r.pr));
    return {
        per_judge,
        by_week,
        judgments,
        prs: prs.size,
        cost_usd: current.reduce((s, r) => s + (Number(r.cost_usd) || 0), 0)
    };
}

/** The Judgments list's outcome filter (#168), in order; `all` is the default. */
export const OUTCOMES = [
    { key: 'all', label: 'All' },
    { key: 'failed', label: 'Failed' },
    { key: 'partly', label: 'Partly met' },
    { key: 'passed', label: 'Passed' }
];

/** The Judgments list's sorts (#168); `newest` is the default. */
export const SORTS = [
    { key: 'newest', label: 'Newest first' },
    { key: 'lowest', label: 'Lowest score first' }
];

/** Judgments a page (#168). */
export const JUDGMENTS_SHOWN = 50;

const first = v => (Array.isArray(v) ? v[0] : v);

/**
 * The Judgments list's filters from the URL's query (#168): anything unknown is its default.
 *
 * @param {Record<string, string | string[] | undefined>} query
 * @param {Array<{ judge: string }>} [judges] the project's judges
 * @returns {{ outcome: string, judge: string, sort: string, page: unknown }}
 */
export function judgments_query(query, judges = JUDGES) {
    /** @param {unknown} v @param {string[]} keys @param {string} fallback */
    const pick = (v, keys, fallback) => (typeof v === 'string' && keys.includes(v) ? v : fallback);
    return {
        outcome: pick(first(query.outcome), OUTCOMES.map(o => o.key), 'all'),
        judge: pick(first(query.judge), judges.map(j => j.judge), 'all'),
        sort: pick(first(query.sort), SORTS.map(o => o.key), 'newest'),
        page: first(query.page)
    };
}

/**
 * The query string of a Judgments view (#168), leaving out the defaults and page 1, so the
 * plain view is `''`.
 *
 * @param {{ outcome?: string, judge?: string, sort?: string, page?: unknown }} q
 * @returns {string} '' or e.g. '?outcome=failed&judge=scope'
 */
export function judgments_search(q) {
    const params = new URLSearchParams();
    if (q.outcome && q.outcome !== 'all') params.set('outcome', q.outcome);
    if (q.judge && q.judge !== 'all') params.set('judge', q.judge);
    if (q.sort && q.sort !== 'newest') params.set('sort', q.sort);
    const page = Number(q.page);
    if (Number.isInteger(page) && page > 1) params.set('page', String(page));
    const s = params.toString();
    return s ? `?${s}` : '';
}

/**
 * One page of the Judgments list (#168): eval_summary's `judgments` filtered by outcome and
 * judge and sorted, with the counts the filters' links show. An outcome's count is under the
 * chosen judge and a judge's under the chosen outcome, so each count is what its link lists;
 * `all` includes judgments with no score (listed only under All). Newest first is by the PR's
 * merge (or opening), undated last, then the higher PR, then the judges' order; lowest score
 * first puts unscored last and breaks ties newest first.
 *
 * @template {Record<string, any>} T
 * @param {T[]} judgments
 * @param {{ outcome: string, judge: string, sort: string, page?: unknown }} q from judgments_query
 * @param {{ judges?: Array<{ judge: string }>, per?: number }} [options]
 */
export function judgments_view(judgments, q, { judges = JUDGES, per = JUDGMENTS_SHOWN } = {}) {
    const of_outcome = (j, outcome) => outcome === 'all' || j.kind === outcome;
    const of_judge = (j, judge) => judge === 'all' || j.judge === judge;
    const count = (outcome, judge) => judgments.filter(j => of_outcome(j, outcome) && of_judge(j, judge)).length;

    const outcomes = Object.fromEntries(OUTCOMES.map(o => [o.key, count(o.key, q.judge)]));
    const by_judge = Object.fromEntries(['all', ...judges.map(j => j.judge)].map(k => [k, count(q.outcome, k)]));

    const rank = new Map(judges.map((j, i) => [j.judge, i]));
    const order = j => rank.get(j.judge) ?? judges.length;
    const newest = (a, b) => (b.at ?? -Infinity) - (a.at ?? -Infinity) || b.pr - a.pr || order(a) - order(b);
    const lowest = (a, b) => (a.score ?? Infinity) - (b.score ?? Infinity) || newest(a, b);
    const list = judgments
        .filter(j => of_outcome(j, q.outcome) && of_judge(j, q.judge))
        .sort(q.sort === 'lowest' ? lowest : newest);

    const page = page_of(list.length, q.page, per);
    return {
        counts: { outcomes, judges: by_judge },
        total: list.length,
        page,
        list: list.slice(page.start, page.end)
    };
}

/** A result's `details` JSON, or null when it's missing or unreadable. */
export function parse_details(text) {
    if (!text) return null;
    try {
        return JSON.parse(text);
    } catch {
        return null;
    }
}
