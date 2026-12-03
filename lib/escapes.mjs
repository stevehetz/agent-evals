// Pure rules for escaped defects (#15): a merged agent PR that needed fixing afterwards, worked
// out from what happened in the 7 days after its merge. lib/collect.mjs gathers the inputs
// (the PR's changed files, the PRs merged after it and their files, the issue's reopenings);
// the Time to signal page shows the rate and the evidence.
//
// A merged agent PR escaped if, within ESCAPE_WINDOW_MS of its merge:
// - fix, repair, security: a follow-up PR merged that closes a `bug` issue (fix), is a repair
//   PR (a claude/fix-* branch, or a PR a `repair` run in `runs` opened, i.e. the run started
//   before the PR did; a repair of a PR's own failing CI before its merge doesn't count) or a
//   security/codeql-* PR, and either names it (#167: its title, body or a closing issue's body
//   refers to the PR or the PR's issue: `named`) or rewrites its lines (removes or changes a
//   line the PR added, matched by content in the same file; lockfiles, docs/, *.md, test files
//   and smoke scripts don't count, nor short or punctuation-only lines). Sharing a file alone
//   no longer counts (it did under rule v1);
// - revert: a PR titled `Revert "…"` naming it merged;
// - reopened: its issue was reopened.
// Dependabot and deps/* PRs never count, and neither do follow-ups to a PR that changed only
// files that don't count. The evidence is kept: the files and a note (`named`, or the lines).
// ESCAPE_RULE is stored with each decision, so the collector decides older ones again.

import { parse_db_date } from './dates.mjs';
import { day_of } from './stats.mjs';
import { bucket_list, bucket_size, week_of } from './time-to-signal.mjs';

const DAY = 24 * 3600 * 1000;

export const ESCAPE_WINDOW_MS = 7 * DAY;

/** The version of the rules below, stored as `escape_rule` with each decision (#167). */
export const ESCAPE_RULE = 'v2';

/** A line with fewer non-space characters than this is too common to match by content. */
export const MIN_LINE_CHARS = 8;

/**
 * Rows decided under an older rule that the collector decides again per project and run, so
 * its GitHub reads stay near a normal run's.
 */
export const REDECIDE_PER_RUN = 10;

/** How long a stored note of matched lines may be. */
export const NOTE_MAX = 200;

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

/** Test files and smoke scripts: fixing a shared test isn't a defect in a PR that touched it. */
export function is_test_path(path) {
    const name = path.split('/').pop() || '';
    if (/(^|\/)(test|tests|__tests__)\//.test(path)) return true;
    if (/\.(test|spec)\./.test(name)) return true;
    return /(^|\/)scripts\/[^/]*smoke[^/]*$/.test(path);
}

/** Whether a file's lines count for the line rule: it counts, and isn't a test or smoke script. */
export function counts_lines(path) {
    return counts_file(path) && !is_test_path(path);
}

/**
 * A diff line's content as matched (trimmed), or null when it's too common to mean anything:
 * blank, only punctuation and brackets, or under MIN_LINE_CHARS non-space characters.
 * @param {string} line
 * @returns {string | null}
 */
export function significant_line(line) {
    const text = String(line).trim();
    if (!text) return null;
    if (/^[\p{P}\p{S}\s]*$/u.test(text)) return null;
    if (text.replace(/\s/g, '').length < MIN_LINE_CHARS) return null;
    return text;
}

/**
 * The significant lines a unified-diff `patch` (GitHub's, one file's) adds (`+`) or removes (`-`).
 * @param {string | null | undefined} patch
 * @param {'+' | '-'} sign
 * @returns {Set<string>}
 */
export function patch_lines(patch, sign) {
    const out = new Set();
    for (const line of String(patch || '').split('\n')) {
        if (line[0] !== sign) continue;
        if (line.startsWith(`${sign}${sign}${sign} `)) continue; // a ---/+++ file header
        const text = significant_line(line.slice(1));
        if (text) out.add(text);
    }
    return out;
}

/**
 * A changed file as the collector reads it from `GET /pulls/{n}/files` (or just its name).
 * @typedef {{ filename: string, previous_filename?: string | null, patch?: string | null }} PrFile
 */

/** @param {string | PrFile} f @returns {PrFile} */
function as_file(f) {
    return typeof f === 'string' ? { filename: f } : f;
}

/** @param {PrFile} f @returns {string[]} */
function paths_of(f) {
    return /** @type {string[]} */ ([f.filename, f.previous_filename].filter(Boolean));
}

const escape_re = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Whether a follow-up PR names `pr` or its issue: `#<n>`, `<repo>#<n>`, or the PR's or issue's
 * URL, in its title, body or a closing issue's body.
 * @param {object} c { title, body, closing_bodies: string[] }
 * @param {object} pr { number, issue: { number } | null }
 * @param {string | null} [repo] `owner/name`; without it a URL of any repo counts
 */
export function names_pr(c, pr, repo = null) {
    const text = [c.title, c.body, ...(c.closing_bodies || [])].filter(Boolean).join('\n');
    if (!text) return false;
    const numbers = [pr.number, pr.issue?.number].filter(n => Number.isInteger(n) && n > 0);
    const repo_re = repo ? escape_re(repo) : '[\\w.-]+/[\\w.-]+';
    return numbers.some(n => {
        const short = new RegExp(`(?<![\\w/&#])#${n}(?!\\d)`);
        const full = new RegExp(`(?<![\\w/])${repo_re}#${n}(?!\\d)`, 'i');
        const url = new RegExp(`github\\.com/${repo_re}/(pull|issues)/${n}(?!\\d)`, 'i');
        return short.test(text) || (Boolean(repo) && full.test(text)) || url.test(text);
    });
}

/**
 * The lines a follow-up PR removes or changes that `pr` added (#167): matched by content
 * within the same file (or its old name), only in files whose lines count. A file without a
 * patch (too large, binary) matches nothing.
 * @param {PrFile[]} own the PR's files
 * @param {PrFile[]} theirs the follow-up's files
 * @returns {{ files: string[], lines: string[] }}
 */
export function rewritten_lines(own, theirs) {
    /** @type {Map<string, Set<string>>} */
    const added = new Map();
    for (const f of own) {
        if (!f.patch || !counts_lines(f.filename)) continue;
        added.set(f.filename, patch_lines(f.patch, '+'));
    }
    const files = new Set();
    const lines = new Set();
    for (const f of theirs) {
        if (!f.patch) continue;
        const removed = patch_lines(f.patch, '-');
        for (const path of paths_of(f)) {
            const mine = added.get(path);
            if (!mine) continue;
            for (const line of removed) {
                if (mine.has(line)) {
                    files.add(path);
                    lines.add(line);
                }
            }
        }
    }
    return { files: [...files].sort(), lines: [...lines] };
}

/** The note kept for matched lines: each in backticks, ' · ' between, cut to NOTE_MAX. */
export function lines_note(lines) {
    const text = lines.map(l => '`' + l + '`').join(' · ');
    return text.length > NOTE_MAX ? `${text.slice(0, NOTE_MAX - 1)}…` : text;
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
 * `escaped` is 1 with the earliest escape's evidence, or 0, and `escape_rule` ESCAPE_RULE.
 * @param {object} p
 * @param {object} p.pr { number, title, merged_at,
 *   issue: { number, reopened_at: string[] } | null }
 * @param {Array<string | PrFile>} p.files the PR's changed files, with their patches
 * @param {object[]} p.prs the project's PRs ({ number, title, body, head, author, merged_at,
 *   closing_labels, closing_bodies })
 * @param {Map<number, Array<string | PrFile>>} p.files_of the fix candidates' changed files
 * @param {object[]} [p.runs] `runs` rows of the project
 * @param {string | null} [p.repo] `owner/name`, for references to the PR by repo or URL
 * @param {number} [p.now]
 * @returns {{ escaped: 0 | 1 | null, escaped_by: number | null,
 *   escape_kind: EscapeKind | null, escape_files: string | null, escape_note: string | null,
 *   escape_rule: string | null }}
 */
export function find_escape({ pr, files, prs, files_of, runs = [], repo = null, now = Date.now() }) {
    const none = {
        escaped: null,
        escaped_by: null,
        escape_kind: null,
        escape_files: null,
        escape_note: null,
        escape_rule: null
    };
    if (!pr.merged_at || !is_decidable(pr.merged_at, now)) return none;
    const merged = Date.parse(pr.merged_at);
    const own_files = files.map(as_file);
    const own = new Set(own_files.flatMap(paths_of).filter(counts_file));

    /**
     * @type {{ at: number, kind: EscapeKind, by: number | null, files: string[],
     *   note: string | null }[]}
     */
    const found = [];
    // Follow-up PRs only count for a PR that changed files that count
    if (own.size) {
        for (const c of merged_after(pr, prs)) {
            const at = Date.parse(c.merged_at);
            if (is_revert_of(c, pr)) {
                found.push({ at, kind: 'revert', by: c.number, files: [], note: null });
                continue;
            }
            const kind = fix_kind(c, runs);
            if (!kind) continue;
            const theirs = (files_of.get(c.number) || []).map(as_file);
            if (names_pr(c, pr, repo)) {
                const shared = [...new Set(theirs.flatMap(paths_of))].filter(f => own.has(f));
                found.push({ at, kind, by: c.number, files: shared.sort(), note: 'named' });
                continue;
            }
            const hit = rewritten_lines(own_files, theirs);
            if (hit.lines.length) {
                found.push({ at, kind, by: c.number, files: hit.files, note: lines_note(hit.lines) });
            }
        }
    }
    for (const at of pr.issue?.reopened_at || []) {
        if (in_window(merged, at)) {
            found.push({ at: Date.parse(at), kind: 'reopened', by: null, files: [], note: null });
        }
    }

    found.sort((a, b) => a.at - b.at);
    const first = found[0];
    if (!first) return { ...none, escaped: 0, escape_rule: ESCAPE_RULE };
    return {
        escaped: 1,
        escaped_by: first.by,
        escape_kind: first.kind,
        escape_files: first.files.length ? first.files.join(', ') : null,
        escape_note: first.note,
        escape_rule: ESCAPE_RULE
    };
}

/** Whether a row's escape was decided under another rule than ESCAPE_RULE (or none stored). */
export function is_stale(row) {
    return (row.escape_rule || null) !== ESCAPE_RULE;
}

/**
 * The stored rows decided under an older rule, to decide again (#167): merged and decided,
 * `escape_rule` not ESCAPE_RULE, newest merge first, at most `limit`.
 * @param {object[]} rows `work_items` rows
 * @param {number} limit
 * @returns {number[]} their PRs
 */
export function stale_decisions(rows, limit) {
    return rows
        .filter(r => is_decided(r.escaped) && r.merged_at && is_stale(r))
        .map(r => ({ pr: Number(r.pr), at: parse_db_date(r.merged_at) }))
        .sort((a, b) => (b.at || 0) - (a.at || 0))
        .slice(0, limit)
        .map(r => r.pr);
}

/**
 * The escape fields to write when a decided row is decided again: every field, the ones now
 * empty cleared ('' for text, 0 for `escaped_by`, which reads as no PR), so nothing of the
 * old decision is left.
 * @param {Record<string, any>} escape `find_escape`'s answer
 */
export function redecided_fields(escape) {
    return {
        ...escape,
        escaped_by: escape.escaped_by ?? 0,
        escape_kind: escape.escape_kind ?? '',
        escape_files: escape.escape_files ?? '',
        escape_note: escape.escape_note ?? ''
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
    // Decided under an older rule, waiting for the collector to decide them again (#167)
    const stale = decided.filter(x => is_stale(x.item)).length;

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
            // 0 is how a decision made again clears the PR (redecided_fields)
            by: is_decided(item.escaped_by) ? Number(item.escaped_by) || null : null,
            files: item.escape_files ? String(item.escape_files).split(', ') : [],
            note: item.escape_note ? String(item.escape_note) : null,
            stale: is_stale(item)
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
        stale,
        size,
        buckets,
        escapes
    };
}
