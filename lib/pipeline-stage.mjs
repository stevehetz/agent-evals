// Pure rules for the Work page's Pipeline column and "Running now" strip (#50): where each issue
// or PR is in the agent pipeline (AGENTS.md, "The cloud agent"), from its labels, its linked PR,
// that PR's CI and the agent runs in progress. lib/live-copy.mjs reads the runs from GitHub and
// keeps a copy in InvokeDB (#81); this file decides.

/** The stages, in the order of the issue's table, with their badge tone. */
export const STAGES = {
    not_started: { label: 'Not started', tone: 'muted' },
    queued: { label: 'Queued', tone: 'muted' },
    implementing: { label: 'Implementing', tone: 'running' },
    in_review: { label: 'In review', tone: 'running' },
    revising: { label: 'Revising', tone: 'running' },
    fixing_ci: { label: 'Fixing CI', tone: 'critical' },
    resolving: { label: 'Resolving conflicts', tone: 'running' },
    ready: { label: 'Ready to merge', tone: 'good' },
    owner: { label: 'Waiting on owner', tone: 'owner' },
    merged: { label: 'Merged', tone: 'muted' }
};

/** The agent workflow (its file's name) whose run in progress puts an item in a stage. */
export const STAGE_BY_AGENT = {
    implement: 'implementing',
    review: 'in_review',
    revise: 'revising',
    repair: 'fixing_ci',
    resolve: 'resolving'
};

/** Labels that hand an item to the owner, in the order they're named. */
export const OWNER_LABELS = ['hold', 'needs-owner', 'agent-stuck'];
/** Each owner label in words, for the stage's reason (#66). */
const OWNER_WORDS = { hold: 'held', 'needs-owner': 'needs your review', 'agent-stuck': 'agent stuck' };

/**
 * Why an item waits on the owner, in words, or null: its own owner labels, then its open PR's,
 * named so it doesn't read as a label of the item ("PR #64 held").
 */
function owner_reason(own_labels, pr) {
    const words = labels => OWNER_LABELS.filter(l => labels.has(l)).map(l => OWNER_WORDS[l]);
    const own = words(new Set(own_labels));
    if (own.length) return own.join(', ');
    const theirs = pr ? words(new Set(pr.labels || [])) : [];
    if (!theirs.length) return null;
    return pr.number ? `PR #${pr.number} ${theirs.join(', ')}` : theirs.join(', ');
}

/** The label that queues an issue for implement. */
export const AGENT_LABEL = 'agent';

/**
 * @typedef {{ number: number, state: string, labels?: string[] | null }} LinkedPr
 * @typedef {{ agent: string, status: string, started_at: string | null, url: string }} ActiveRun
 * @typedef {'success' | 'failure' | 'pending' | null} Ci
 * @typedef {{ key: string, label: string, tone: string, detail: string | null,
 *   run: ActiveRun | null }} Stage
 */

const stage = (key, { detail = null, run = null } = {}) => ({ key, ...STAGES[key], detail, run });

/** 'implement' from '.github/workflows/implement.yml' (or a bare name). */
export function agent_of(path) {
    const base = String(path || '').split('/').pop() || '';
    return base.replace(/\.ya?ml$/, '');
}

/**
 * One issue or PR's pipeline stage, or null when it's closed or merged (its row shows none).
 * First a run in progress (the newest one's stage, linked), then the owner's labels on it or
 * its PR (hold, needs-owner, agent-stuck: Waiting on owner, saying which), then:
 * - an open PR (the item, or an issue's linked PR): CI failed → Fixing CI; `review-changes` →
 *   Revising; `review-ok` with CI passed (or unknown, without live data) → Ready to merge;
 *   otherwise (no verdict yet, or CI still running) → In review;
 * - an open issue whose PR merged → Merged; labelled `agent` → Queued; else Not started.
 * @param {{ kind: string, state: string, labels: string[] }} item
 * @param {{ pr?: LinkedPr | null, ci?: Ci, runs?: ActiveRun[] }} [o] `pr` an issue's linked PR
 * @returns {Stage | null}
 */
export function pipeline_stage(item, { pr = null, ci = null, runs = [] } = {}) {
    if (String(item.state || 'open').toLowerCase() !== 'open') return null;
    if (item.kind === 'draft') return null;

    const active = runs
        .filter(r => STAGE_BY_AGENT[r.agent])
        .sort((a, b) => String(b.started_at || '').localeCompare(String(a.started_at || '')));
    if (active[0]) return stage(STAGE_BY_AGENT[active[0].agent], { run: active[0] });

    const own = item.kind === 'pr';
    const linked = own ? { number: 0, state: 'open', labels: item.labels } : pr;
    const pr_state = String(linked?.state || '').toLowerCase();
    const open_pr = pr_state === 'open';
    const labels = new Set([...(item.labels || []), ...(open_pr ? linked?.labels || [] : [])]);

    const why = owner_reason(item.labels || [], !own && open_pr ? linked : null);
    if (why) return stage('owner', { detail: why });

    if (open_pr) {
        if (ci === 'failure') return stage('fixing_ci');
        if (labels.has('review-changes')) return stage('revising');
        if (labels.has('review-ok')) {
            if (ci === 'pending') return stage('in_review', { detail: 'CI running' });
            return stage('ready');
        }
        return stage('in_review');
    }
    if (pr_state === 'merged') return stage('merged');
    if (labels.has(AGENT_LABEL)) return stage('queued');
    return stage('not_started');
}

/**
 * What a workflow run is about: its PR (from the run's own PR list, or its head branch being an
 * open PR's) and its issue (a `<issue>-<slug>` branch, or `#N` in an implement run's title).
 * Implement runs are dispatched on `main`, so without `#N` in their title they name nothing.
 * @param {{ path?: string, head_branch?: string | null, display_title?: string | null,
 *   pull_requests?: { number: number }[] }} run
 * @param {{ number: number, head: string }[]} open_prs the repo's open PRs and head branches
 * @returns {{ pr: number | null, issue: number | null }}
 */
export function run_target(run, open_prs = []) {
    const branch = String(run.head_branch || '');
    const by_branch = open_prs.find(p => p.head === branch);
    const pr = run.pull_requests?.[0]?.number ?? by_branch?.number ?? null;
    const prefix = branch.match(/^(\d+)-/);
    let issue = prefix ? Number(prefix[1]) : null;
    if (issue === null && agent_of(run.path) === 'implement') {
        const title = String(run.display_title || '').match(/#(\d+)/);
        if (title) issue = Number(title[1]);
    }
    return { pr, issue };
}

/**
 * The repo's agent runs in progress or queued (the stages' agents only), with what each is
 * about, newest first.
 * @param {string} repo
 * @param {any[]} runs GitHub workflow runs (status in_progress or queued)
 * @param {{ number: number, head: string }[]} open_prs
 */
export function active_agent_runs(repo, runs, open_prs = []) {
    const seen = new Set();
    return runs
        .filter(r => {
            if (seen.has(r.id)) return false;
            seen.add(r.id);
            return STAGE_BY_AGENT[agent_of(r.path)];
        })
        .map(r => ({
            repo,
            id: r.id,
            agent: agent_of(r.path),
            status: String(r.status || 'in_progress'),
            started_at: r.run_started_at || r.created_at || null,
            url: r.html_url,
            ...run_target(r, open_prs)
        }))
        .sort((a, b) => String(b.started_at || '').localeCompare(String(a.started_at || '')));
}

/**
 * Each open PR's CI from the repo's recent workflow runs: the newest run of a CI workflow on
 * its head branch, 'pending' while it runs, else 'success' or 'failure' (any other conclusion
 * but skipped or neutral counts as failed). Keyed by head branch.
 * @param {any[]} runs recent workflow runs, any status
 * @param {string[]} [ci_workflows] the CI workflows' names ('ci' for ci.yml)
 * @returns {Record<string, Ci>}
 */
export function ci_by_branch(runs, ci_workflows = ['ci']) {
    const out = {};
    const newest = {};
    for (const r of runs) {
        if (!ci_workflows.includes(agent_of(r.path))) continue;
        const branch = r.head_branch;
        if (!branch) continue;
        const at = String(r.run_started_at || r.created_at || '');
        if (newest[branch] !== undefined && newest[branch] >= at) continue;
        newest[branch] = at;
        if (r.status !== 'completed') out[branch] = 'pending';
        else if (['success', 'skipped', 'neutral'].includes(r.conclusion)) out[branch] = 'success';
        else out[branch] = 'failure';
    }
    return out;
}

/**
 * The runs in progress for one Work row: those naming its issue or its PR (a PR row: its
 * number; an issue row: its number or its linked PR's).
 * @param {{ kind: string, repo: string | null, number: number | null, pr?: number | null }} row
 * @param {{ repo: string, pr: number | null, issue: number | null }[]} runs
 */
export function runs_for(row, runs) {
    if (!row.repo || !row.number) return [];
    return runs.filter(r => {
        if (r.repo !== row.repo) return false;
        if (row.kind === 'pr') return r.pr === row.number;
        return r.issue === row.number || (row.pr != null && r.pr === Number(row.pr));
    });
}

/**
 * How long a run has been going, short: '45s', '4m', '1h 5m'; null without a start.
 * @param {string | null} started_at ISO
 * @param {number} now
 */
export function elapsed(started_at, now) {
    const t = Date.parse(String(started_at || ''));
    if (!Number.isFinite(t)) return null;
    const s = Math.max(0, Math.floor((now - t) / 1000));
    if (s < 60) return `${s}s`;
    const m = Math.floor(s / 60);
    if (m < 60) return `${m}m`;
    return `${Math.floor(m / 60)}h ${m % 60}m`;
}
