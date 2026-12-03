// The Judges page's numbers (#5): each judge's pass rate and mean score, pass rates by week of
// the merge, the failed judgments and the partly met ones (#162). Pure; only
// results of a judge's current version count, so a new rubric starts a fresh record.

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
 * @param {{ judges?: Array<Record<string, any>>, worst?: number }} [options]
 */
export function eval_summary(results, items, { judges = JUDGES, worst = 20 } = {}) {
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

    // The judgments of a kind, lowest scores first
    const listed = kind =>
        current
            .filter(r => judgment_kind(r) === kind)
            .sort((a, b) => (a.score ?? 0) - (b.score ?? 0) || b.pr - a.pr)
            .slice(0, worst)
            .map(r => ({
                pr: r.pr,
                issue: item_by_pr.get(r.pr)?.issue ?? null,
                judge: r.judge,
                label: judges.find(j => j.judge === r.judge)?.label ?? r.judge,
                score: r.score,
                reasoning: r.reasoning,
                details: parse_details(r.details)
            }));

    const prs = new Set(current.map(r => r.pr));
    return {
        per_judge,
        by_week,
        failed: listed('failed'),
        partly: listed('partly'),
        prs: prs.size,
        cost_usd: current.reduce((s, r) => s + (Number(r.cost_usd) || 0), 0)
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
