// InvokeDB's copy of the live pipeline (#81), kept beside the boards' copy (#77): each pipeline
// repo's agent runs in progress or queued and its open PRs (head branch, labels, CI, mergeable), read from
// GitHub by the boards' refresh (lib/boards-sync.mjs) and stored in `live_pipeline`, so a Work
// load reads only InvokeDB. One row per run (`run:<repo>:<id>`), per open PR
// (`pr:<repo>:<n>`), per repo GitHub wouldn't read (`failed:<repo>`), and one `meta` row with
// the read's time. The stages' rules stay in lib/pipeline-stage.mjs.

import { OWNER_PR_LABELS } from './boards.mjs';
import { active_agent_runs, ci_by_branch } from './pipeline-stage.mjs';

/** The `meta` row's key. */
export const META_KEY = 'meta';

/**
 * A copy older than this isn't used (the refresh stopped, or GitHub is down): the stages come
 * from the labels then, as they do without a copy. The refresh runs every minute (the pinger)
 * and every 15 s while Work is open, so a working copy is never near it.
 */
export const LIVE_MAX_AGE_MS = 3 * 60_000;

/** The fields compared to decide whether a stored row changed. */
export const LIVE_FIELDS = [
    'kind',
    'repo',
    'number',
    'agent',
    'status',
    'started_at',
    'url',
    'pr',
    'issue',
    'head',
    'labels',
    'ci',
    'mergeable',
    'fetched_at',
    'error'
];

/**
 * @typedef {{ repo: string, id: number, agent: string, status: string,
 *   started_at: string | null, url: string, pr: number | null, issue: number | null }} LiveRun
 * @typedef {{ number: number, head: string, labels: string[],
 *   ci: 'success' | 'failure' | 'pending' | null,
 *   mergeable?: 'clean' | 'conflicting' | null }} LivePr
 * @typedef {{ enabled: boolean, runs: LiveRun[], prs: Record<string, Record<number, LivePr>>,
 *   failed: string[] }} LivePipeline
 */

/** No copy (or an old one): no runs, and every stage from the labels. */
export const NO_LIVE = Object.freeze({ enabled: false, runs: [], prs: {}, failed: [] });

/**
 * GitHub's `mergeable` of a PR (#175) as stored: true → 'clean', false → 'conflicting', and
 * null (GitHub still computing it, or not read) → null.
 * @param {boolean | null | undefined} mergeable
 * @returns {'clean' | 'conflicting' | null}
 */
export function mergeable_of(mergeable) {
    if (mergeable === true) return 'clean';
    if (mergeable === false) return 'conflicting';
    return null;
}

/**
 * Every repo's agent runs in progress or queued, and its open PRs with their labels and CI
 * (the newest run of `ci_workflows[repo]`, default `ci`, on the PR's branch). Four GitHub
 * calls a repo, plus one per open PR waiting on the owner (`hold` or `needs-owner`) for
 * whether it merges cleanly (#175: the list of PRs doesn't say; a PR GitHub won't read, or is
 * still computing, has it null). A repo GitHub won't read is listed in `failed`, never thrown.
 * @param {{ json: (path: string) => Promise<any> }} gh
 * @param {string[]} repos `owner/name`
 * @param {Record<string, string[]>} [ci_workflows]
 * @returns {Promise<LivePipeline>}
 */
export async function fetch_live(gh, repos, ci_workflows = {}) {
    /** @type {LivePipeline} */
    const out = { enabled: true, runs: [], prs: {}, failed: [] };
    await Promise.all(
        repos.map(async repo => {
            try {
                const [in_progress, queued, recent, pulls] = await Promise.all([
                    gh.json(`/repos/${repo}/actions/runs?status=in_progress&per_page=100`),
                    gh.json(`/repos/${repo}/actions/runs?status=queued&per_page=100`),
                    gh.json(`/repos/${repo}/actions/runs?per_page=100`),
                    gh.json(`/repos/${repo}/pulls?state=open&per_page=100`)
                ]);
                const open = pulls.map(p => ({ number: p.number, head: p.head.ref }));
                const mergeable = Object.fromEntries(
                    await Promise.all(
                        pulls
                            .filter(p => (p.labels || []).some(l => OWNER_PR_LABELS.includes(l.name)))
                            .map(async p => {
                                const full = await gh
                                    .json(`/repos/${repo}/pulls/${p.number}`)
                                    .catch(() => null);
                                return [p.number, mergeable_of(full?.mergeable)];
                            })
                    )
                );
                const ci = ci_by_branch(
                    [...in_progress.workflow_runs, ...recent.workflow_runs],
                    ci_workflows[repo] || ['ci']
                );
                out.prs[repo] = Object.fromEntries(
                    pulls.map(p => [
                        p.number,
                        {
                            number: p.number,
                            head: p.head.ref,
                            labels: (p.labels || []).map(l => l.name),
                            ci: ci[p.head.ref] ?? null,
                            mergeable: mergeable[p.number] ?? null
                        }
                    ])
                );
                out.runs.push(
                    ...active_agent_runs(repo, [...in_progress.workflow_runs, ...queued.workflow_runs], open)
                );
            } catch {
                out.failed.push(repo);
            }
        })
    );
    out.runs.sort((a, b) => String(b.started_at || '').localeCompare(String(a.started_at || '')));
    out.failed.sort();
    return out;
}

/**
 * The `live_pipeline` rows for a read of the live pipeline made at `fetched_at` (epoch ms).
 * @param {LivePipeline} live
 * @param {number} fetched_at
 */
export function live_rows(live, fetched_at) {
    const rows = [{ key: META_KEY, kind: 'meta', fetched_at, error: live.failed.length ? `couldn't read ${live.failed.join(', ')}` : '' }];
    for (const r of live.runs) {
        rows.push({
            key: `run:${r.repo}:${r.id}`,
            kind: 'run',
            repo: r.repo,
            number: r.id,
            agent: r.agent,
            status: r.status,
            started_at: r.started_at || '',
            url: r.url || '',
            pr: r.pr ?? null,
            issue: r.issue ?? null
        });
    }
    for (const [repo, prs] of Object.entries(live.prs)) {
        for (const p of Object.values(prs)) {
            rows.push({
                key: `pr:${repo}:${p.number}`,
                kind: 'pr',
                repo,
                number: p.number,
                head: p.head,
                labels: p.labels.join(','),
                ci: p.ci || '',
                mergeable: p.mergeable || ''
            });
        }
    }
    for (const repo of live.failed) rows.push({ key: `failed:${repo}`, kind: 'failed', repo });
    return rows;
}

/**
 * The live pipeline from the stored rows, as the Work page uses it; NO_LIVE when there's no
 * `meta` row or it's older than LIVE_MAX_AGE_MS. Run durations tick from each run's own
 * `started_at`, not from when the copy was made.
 * @param {any[]} rows
 * @param {number} now
 * @returns {LivePipeline}
 */
export function live_from_rows(rows, now) {
    const meta = rows.find(r => r.key === META_KEY);
    const at = Number(meta?.fetched_at) || 0;
    if (!at || now - at > LIVE_MAX_AGE_MS) return NO_LIVE;
    /** @type {LivePipeline} */
    const out = { enabled: true, runs: [], prs: {}, failed: [] };
    const seen = new Set();
    for (const r of rows) {
        if (seen.has(r.key)) continue;
        seen.add(r.key);
        if (r.kind === 'run') {
            out.runs.push({
                repo: r.repo,
                id: Number(r.number),
                agent: r.agent,
                status: r.status || 'in_progress',
                started_at: r.started_at || null,
                url: r.url || '',
                pr: num(r.pr),
                issue: num(r.issue)
            });
        } else if (r.kind === 'pr') {
            const n = Number(r.number);
            (out.prs[r.repo] ??= {})[n] = {
                number: n,
                head: r.head || '',
                labels: String(r.labels || '').split(',').map(s => s.trim()).filter(Boolean),
                ci: ['success', 'failure', 'pending'].includes(r.ci) ? r.ci : null,
                mergeable: ['clean', 'conflicting'].includes(r.mergeable) ? r.mergeable : null
            };
        } else if (r.kind === 'failed') out.failed.push(r.repo);
    }
    out.runs.sort((a, b) => String(b.started_at || '').localeCompare(String(a.started_at || '')));
    out.failed.sort();
    return out;
}

const num = v => (v === null || v === undefined || v === '' ? null : Number(v));

/**
 * What to write so the stored rows match the fresh ones, keyed by `key`: rows to insert,
 * updates (the `_id` and only the changed fields; one that became empty is set to null) and
 * the `_id`s of rows no longer there (and of a key stored twice, all but the first).
 */
export function diff_live(stored, fresh) {
    const by_key = new Map();
    const remove = [];
    for (const row of stored) {
        if (by_key.has(row.key)) remove.push(row._id);
        else by_key.set(row.key, row);
    }
    const insert = [];
    const update = [];
    const fresh_keys = new Set();
    for (const row of fresh) {
        if (fresh_keys.has(row.key)) continue;
        fresh_keys.add(row.key);
        const old = by_key.get(row.key);
        if (!old) {
            insert.push(row);
            continue;
        }
        const changed = {};
        for (const f of LIVE_FIELDS) if (!same(old[f], row[f])) changed[f] = row[f] ?? null;
        if (Object.keys(changed).length) update.push({ _id: old._id, ...changed });
    }
    for (const [key, row] of by_key) if (!fresh_keys.has(key)) remove.push(row._id);
    return { insert, update, remove };
}

function same(a, b) {
    const empty = v => v === null || v === undefined || v === '';
    if (empty(a) && empty(b)) return true;
    if (empty(a) || empty(b)) return false;
    if (typeof b === 'number') return Number(a) === b;
    return String(a) === String(b);
}

/**
 * Reads the live pipeline from GitHub and writes what changed into `live_pipeline`. Called by
 * the boards' refresh while it holds the lock; its errors are the caller's to keep from
 * failing the boards.
 * @param {{
 *   gh: { json: (path: string) => Promise<any> },
 *   db: { query_all: Function, insert: Function, update: Function, delete: Function },
 *   table: string,
 *   repos: string[],
 *   ci_workflows?: Record<string, string[]>,
 *   now?: () => number
 * }} o
 */
export async function refresh_live({ gh, db, table, repos, ci_workflows = {}, now = Date.now }) {
    const live = await fetch_live(gh, repos, ci_workflows);
    const fresh = live_rows(live, now());
    const { insert, update, remove } = diff_live(await db.query_all(table), fresh);
    if (insert.length) await db.insert(table, insert);
    if (update.length) await db.update(table, update);
    if (remove.length) await db.delete(table, remove);
    return {
        runs: live.runs.length,
        failed: live.failed,
        inserted: insert.length,
        updated: update.length,
        removed: remove.length
    };
}
