// Pure rules for escaped defects (#15): a merged agent PR that needed fixing afterwards, worked
// out from what happened in the 7 days after its merge. lib/collect.mjs gathers the inputs
// (the PR's changed files, the PRs merged after it and their files, the issue's reopenings);
// the Time to signal page shows the rate and the evidence.
//
// A merged agent PR escaped if, within ESCAPE_WINDOW_MS of its merge:
// - fix, repair, security: a follow-up PR merged that changes one of its files (lockfiles,
//   docs/ and *.md don't count) and closes a `bug` issue (fix), is a repair PR (a claude/fix-*
//   branch, or a PR a `repair` run in `runs` opened, i.e. the run started before the PR did;
//   a repair of a PR's own failing CI before its merge doesn't count) or a security/codeql-* PR;
// - revert: a PR titled `Revert "…"` naming it merged;
// - reopened: its issue was reopened.
// Dependabot and deps/* PRs never count, and neither do follow-ups to a PR that changed only
// files that don't count. The file overlap is a heuristic (an unrelated bug in a busy file
// counts too), so the shared files are kept as evidence.

import { parse_db_date } from './dates.mjs';
import { day_of } from './stats.mjs';
import { bucket_list, bucket_size, week_of } from './time-to-signal.mjs';

const DAY = 24 * 3600 * 1000;

export const ESCAPE_WINDOW_MS = 7 * DAY;

/** @typedef {'fix' | 'repair' | 'security' | 'revert' | 'reopened'} EscapeKind */
export const ESCAPE_KINDS = ['fix', 'repair', 'security', 'revert', 'reopened'];

const LOCKFILES = new Set([
    'package-lock.json',
    'npm-shrinkwrap.json',
    'yarn.lock',
    'pnpm-lock.yaml',
    'bun.lock',
    'bun.lockb',
    'Cargo.lock',
    'Gemfile.lock',
    'poetry.lock',
    'uv.lock',
    'Pipfile.lock',
    'composer.lock',
    'go.sum'
]);

/** Whether a changed file counts for the overlap: not a lockfile, not under docs/, not *.md. */
export function counts_file(path) {
    const name = path.split('/').pop() || '';
    if (LOCKFILES.has(name)) return false;
    if (path.startsWith('docs/')) return false;
    return !/\.md$/i.test(name);
}

/** Dependabot's and the deps-update agent's PRs, which are never follow-up fixes. */
export function is_excluded_pr(pr) {
    const head = pr.head || '';
    const author = pr.author || '';
    return (
        head.startsWith('dependabot/') ||
        head.startsWith('deps/') ||
        author === 'dependabot' ||
        author === 'dependabot[bot]'
    );
}

/** Whether `candidate` is a revert of `pr`: `Revert "<its title>"`, or naming its number. */
export function is_revert_of(candidate, pr) {
    const title = candidate.title || '';
    if (!title.startsWith('Revert "')) return false;
    if (pr.title && title === `Revert "${pr.title}"`) return true;
    if (new RegExp(`^revert-${pr.number}-`).test(candidate.head || '')) return true;
    return new RegExp(`#${pr.number}\\b`).test(title);
}

/**
 * Whether a `repair` run opened `pr`: a run with that PR that started before the PR was opened.
 * Repair runs that started later fixed the PR's own CI before its merge, which doesn't make it
 * a follow-up fix of another PR.
 */
function opened_by_repair(pr, runs) {
    const opened = Date.parse(pr.created_at);
    if (!Number.isFinite(opened)) return false;
    return runs.some(
        r =>
            r.agent === 'repair' &&
            Number(r.pr) === pr.number &&
            parse_db_date(r.started_at) <= opened
    );
}

/**
 * What kind of follow-up fix a merged PR is (security, repair or fix), or null.
 * @param {object} pr { number, head, author, created_at, closing_labels: string[] }
 * @param {object[]} runs `runs` rows of the project ({ agent, pr, started_at })
 * @returns {'fix' | 'repair' | 'security' | null}
 */
export function fix_kind(pr, runs = []) {
    if (is_excluded_pr(pr)) return null;
    const head = pr.head || '';
    if (head.startsWith('security/codeql-')) return 'security';
    if (head.startsWith('claude/fix-')) return 'repair';
    if (opened_by_repair(pr, runs)) return 'repair';
    if ((pr.closing_labels || []).includes('bug')) return 'fix';
    return null;
}

/** Whether `at` falls in the window after `merged_ms`: after the merge, at most 7 days on. */
export function in_window(merged_ms, at) {
    const t = typeof at === 'number' ? at : Date.parse(at);
    return Number.isFinite(t) && t > merged_ms && t <= merged_ms + ESCAPE_WINDOW_MS;
}

/** Whether 7 days have passed since the merge, so the PR's escape can be decided. */
export function is_decidable(merged_at, now = Date.now()) {
    const merged = parse_db_date(merged_at);
    return Number.isFinite(merged) && now >= merged + ESCAPE_WINDOW_MS;
}

/** The PRs merged in the window after `pr` (not itself, not Dependabot's or deps/*). */
function merged_after(pr, prs) {
    const merged = Date.parse(pr.merged_at);
    return prs.filter(
        c =>
            c.number !== pr.number &&
            c.merged_at &&
            in_window(merged, c.merged_at) &&
            !is_excluded_pr(c)
    );
}

/**
 * The follow-up fix PRs in the window after `pr`, whose changed files the collector reads
 * (reverts need no files).
 * @returns {{ number: number, kind: 'fix' | 'repair' | 'security' }[]}
 */
export function fix_candidates(pr, prs, runs = []) {
    if (!pr.merged_at) return [];
    return merged_after(pr, prs)
        .filter(c => !is_revert_of(c, pr))
        .map(c => ({ number: c.number, kind: fix_kind(c, runs) }))
        .filter(c => c.kind !== null);
}

/**
 * Whether a merged agent PR escaped. All null until 7 days have passed since its merge; then
 * `escaped` is 1 with the earliest escape's evidence, or 0.
 * @param {object} p
 * @param {object} p.pr { number, title, merged_at, issue: { reopened_at: string[] } | null }
 * @param {string[]} p.files the PR's changed files
 * @param {object[]} p.prs the project's PRs ({ number, title, head, author, merged_at,
 *   closing_labels })
 * @param {Map<number, string[]>} p.files_of the changed files of the fix candidates
 * @param {object[]} [p.runs] `runs` rows of the project
 * @param {number} [p.now]
 * @returns {{ escaped: 0 | 1 | null, escaped_by: number | null,
 *   escape_kind: EscapeKind | null, escape_files: string | null }}
 */
export function find_escape({ pr, files, prs, files_of, runs = [], now = Date.now() }) {
    const none = { escaped: null, escaped_by: null, escape_kind: null, escape_files: null };
    if (!pr.merged_at || !is_decidable(pr.merged_at, now)) return none;
    const merged = Date.parse(pr.merged_at);
    const own = new Set(files.filter(counts_file));

    /** @type {{ at: number, kind: EscapeKind, by: number | null, files: string[] }[]} */
    const found = [];
    // Follow-up PRs only count for a PR that changed files that count
    if (own.size) {
        for (const c of merged_after(pr, prs)) {
            const at = Date.parse(c.merged_at);
            if (is_revert_of(c, pr)) {
                found.push({ at, kind: 'revert', by: c.number, files: [] });
                continue;
            }
            const kind = fix_kind(c, runs);
            if (!kind) continue;
            const shared = [...new Set(files_of.get(c.number) || [])].filter(f => own.has(f));
            if (shared.length) found.push({ at, kind, by: c.number, files: shared.sort() });
        }
    }
    for (const at of pr.issue?.reopened_at || []) {
        if (in_window(merged, at)) {
            found.push({ at: Date.parse(at), kind: 'reopened', by: null, files: [] });
        }
    }

    found.sort((a, b) => a.at - b.at);
    const first = found[0];
    if (!first) return { ...none, escaped: 0 };
    return {
        escaped: 1,
        escaped_by: first.by,
        escape_kind: first.kind,
        escape_files: first.files.length ? first.files.join(', ') : null
    };
}

/** Whether a stored `escaped` cell is decided (1 or 0, not null or missing). */
export function is_decided(value) {
    return value !== null && value !== undefined && value !== '';
}

/**
 * The escape rate over `work_items` rows: escaped / decided merged items, overall and per day
 * or week of the merge (UTC), and the escapes, newest first.
 * @param {object[]} items `work_items` rows
 * @param {{ days: number, now?: number, end?: number }} o `days`: items merged in the `days`
 *   UTC days up to `end` (0: all); `end` (default `now`) moves the window back for a quiet
 *   project (#166, `activity_window`), while `now` still decides what's waiting
 */
export function escape_rate(items, { days, now = Date.now(), end = now }) {
    const from = days ? Date.parse(day_of(end - (days - 1) * DAY)) : -Infinity;
    const merged = items
        .map(item => ({ item, at: parse_db_date(item.merged_at) }))
        .filter(x => Number.isFinite(x.at) && x.at >= from && x.at <= end);
    const decided = merged.filter(x => is_decided(x.item.escaped));
    const escaped = decided.filter(x => Number(x.item.escaped) === 1);

    const first = Math.min(end, ...merged.map(x => x.at));
    const size = bucket_size(first, end);
    const key = size === 'week' ? week_of : day_of;
    const buckets = bucket_list(first, end, size).map(start => {
        const mine = decided.filter(x => key(x.at) === start);
        const n = mine.filter(x => Number(x.item.escaped) === 1).length;
        return {
            start,
            decided: mine.length,
            escaped: n,
            rate: mine.length ? n / mine.length : null
        };
    });

    const escapes = escaped
        .sort((a, b) => b.at - a.at)
        .map(({ item }) => ({
            pr: Number(item.pr),
            issue: item.issue ?? null,
            merged_at: item.merged_at,
            kind: item.escape_kind ?? null,
            by: is_decided(item.escaped_by) ? Number(item.escaped_by) : null,
            files: item.escape_files ? String(item.escape_files).split(', ') : []
        }));

    return {
        merged: merged.length,
        decided: decided.length,
        escaped: escaped.length,
        pending: merged.length - decided.length,
        // Of those, merged under 7 days ago (waiting) or past it but not collected yet
        waiting: merged.filter(x => !is_decided(x.item.escaped) && now < x.at + ESCAPE_WINDOW_MS)
            .length,
        uncollected: merged.filter(
            x => !is_decided(x.item.escaped) && now >= x.at + ESCAPE_WINDOW_MS
        ).length,
        rate: decided.length ? escaped.length / decided.length : null,
        size,
        buckets,
        escapes
    };
}
