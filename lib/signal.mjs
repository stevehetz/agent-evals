// Pure rules for a `work_items` row: one agent PR end to end, with the time-to-signal
// timestamps (labelled → PR opened → first CI result → first review verdict → merged →
// deployed → E2E passed). lib/collect.mjs gathers the inputs.

const VERDICT_LABELS = ['review-ok', 'review-changes'];
// An E2E run that starts this long before the deploy it follows still counts (clock skew)
const E2E_SLACK_MS = 60_000;

/**
 * @param {object} p
 * @param {object} p.pr { number, state (OPEN|CLOSED|MERGED), created_at, merged_at,
 *   additions, deletions, labels: string[], label_events: [{ name, at }],
 *   issue: { number, labels: string[], label_events: [{ name, at }] } | null }
 * @param {object[]} p.ci_runs the CI workflow's runs on the PR's branch
 * @param {object[]} p.cd_runs every CD run (deploys of main)
 * @param {object[]} p.e2e_runs every E2E run
 * @param {object[]} p.runs the `runs` rows of this PR (cost, repairs)
 */
export function build_work_item({ pr, ci_runs, cd_runs, e2e_runs, runs }) {
    const issue = pr.issue;
    const labelled_at = first_at(issue?.label_events || [], e => e.name === 'agent');
    const verdicts = (pr.label_events || []).filter(e => VERDICT_LABELS.includes(e.name));
    const merged_at = pr.merged_at || null;

    const deploy = merged_at ? first_completed(cd_runs, merged_at, 0) : null;
    const deployed_at = deploy ? deploy.updated_at : null;
    const e2e = deployed_at ? first_completed(e2e_runs, deployed_at, E2E_SLACK_MS) : null;

    const pr_runs = runs.filter(r => r.pr === pr.number);
    const cost = pr_runs.reduce((sum, r) => sum + (Number(r.cost_usd) || 0), 0);

    return {
        issue: issue?.number ?? null,
        pr: pr.number,
        labelled_at,
        pr_opened_at: pr.created_at,
        first_ci_at: first_ci_at(ci_runs, pr.created_at),
        first_verdict_at: first_at(verdicts, () => true),
        merged_at,
        deployed_at,
        e2e_at: e2e ? e2e.updated_at : null,
        review_rounds: verdicts.filter(e => e.name === 'review-changes').length,
        repairs: pr_runs.filter(r => r.agent === 'repair').length,
        outcome: outcome(pr),
        cost_usd: round(cost, 4),
        lines_changed: (pr.additions || 0) + (pr.deletions || 0)
    };
}

/** merged, closed, stuck, held or open. */
export function outcome(pr) {
    if (pr.state === 'MERGED') return 'merged';
    if (pr.state === 'CLOSED') return 'closed';
    const labels = [...(pr.labels || []), ...(pr.issue?.labels || [])];
    if (labels.includes('agent-stuck')) return 'stuck';
    if (labels.includes('hold') || labels.includes('needs-owner')) return 'held';
    return 'open';
}

/**
 * Nothing about a closed PR changes any more, nor about a merged one with E2E whose escape
 * (lib/escapes.mjs) is decided.
 */
export function is_final(item) {
    if (item.outcome === 'closed') return true;
    const decided = item.escaped !== null && item.escaped !== undefined && item.escaped !== '';
    return item.outcome === 'merged' && Boolean(item.e2e_at) && decided;
}

/** When the first CI run on the branch after the PR opened finished (any conclusion). */
export function first_ci_at(ci_runs, opened_at) {
    const opened = Date.parse(opened_at);
    const done = ci_runs
        .filter(r => r.status === 'completed' && Date.parse(r.created_at) >= opened - E2E_SLACK_MS)
        .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
    return done.length ? done[0].updated_at : null;
}

/** The earliest successful run created at or after `after` (less `slack_ms`). */
export function first_completed(workflow_runs, after, slack_ms) {
    const from = Date.parse(after) - slack_ms;
    const ok = workflow_runs
        .filter(r => r.conclusion === 'success' && Date.parse(r.created_at) >= from)
        .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
    return ok[0] || null;
}

function first_at(events, pick) {
    const at = events
        .filter(pick)
        .map(e => e.at)
        .sort((a, b) => Date.parse(a) - Date.parse(b));
    return at[0] || null;
}

function round(n, places) {
    const f = 10 ** places;
    return Math.round(n * f) / f;
}
