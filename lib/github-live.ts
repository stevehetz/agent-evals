// Live reads from GitHub for the Work page (#50): each pipeline repo's agent runs in progress
// or queued, its open PRs (head branch and labels) and their CI, cached about 30 s. Server-only:
// GITHUB_READ_TOKEN (a classic token with `repo` and `read:project`, used only to read) must
// never reach the browser. Without it,
// `live_pipeline` says it's off and the page falls back to the stages from the labels.
import 'server-only';
import { cacheLife } from 'next/cache';
import { active_agent_runs, ci_by_branch } from './pipeline-stage.mjs';

export interface LiveRun {
    repo: string;
    id: number;
    agent: string;
    status: string;
    started_at: string | null;
    url: string;
    pr: number | null;
    issue: number | null;
}

export interface LivePr {
    number: number;
    head: string;
    labels: string[];
    ci: 'success' | 'failure' | 'pending' | null;
}

export interface LivePipeline {
    enabled: boolean;
    runs: LiveRun[];
    /** Open PRs by repo, then number. */
    prs: Record<string, Record<number, LivePr>>;
    /** Repos GitHub wouldn't read (no access, or an error), so their stages come from labels. */
    failed: string[];
}

const API = 'https://api.github.com';

/** A GitHub GET; with an empty token it's unauthenticated (public repos only). */
async function get<T>(token: string, path: string): Promise<T> {
    const headers: Record<string, string> = {
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28'
    };
    if (token) headers.authorization = `Bearer ${token}`;
    const res = await fetch(`${API}${path}`, { headers });
    if (!res.ok) throw new Error(`GET ${path}: HTTP ${res.status}`);
    return (await res.json()) as T;
}

interface RunsAnswer {
    workflow_runs: Record<string, unknown>[];
}
interface PullAnswer {
    number: number;
    head: { ref: string };
    labels: { name: string }[];
}

/**
 * Every repo's agent runs in progress or queued, and its open PRs with their labels and CI (the
 * newest run of `ci_workflows[repo]`, default `ci`, on the PR's branch). Four GitHub calls a
 * repo, cached 30 s so a page load doesn't call GitHub for every row.
 * @param repos `owner/name`, sorted (part of the cache key)
 */
export async function live_pipeline(
    repos: string[],
    ci_workflows: Record<string, string[]> = {}
): Promise<LivePipeline> {
    'use cache';
    cacheLife({ stale: 30, revalidate: 30, expire: 300 });
    const token = process.env.GITHUB_READ_TOKEN;
    if (!token) return { enabled: false, runs: [], prs: {}, failed: [] };

    const out: LivePipeline = { enabled: true, runs: [], prs: {}, failed: [] };
    await Promise.all(
        repos.map(async repo => {
            try {
                const [in_progress, queued, recent, pulls] = await Promise.all([
                    get<RunsAnswer>(token, `/repos/${repo}/actions/runs?status=in_progress&per_page=100`),
                    get<RunsAnswer>(token, `/repos/${repo}/actions/runs?status=queued&per_page=100`),
                    get<RunsAnswer>(token, `/repos/${repo}/actions/runs?per_page=100`),
                    get<PullAnswer[]>(token, `/repos/${repo}/pulls?state=open&per_page=100`)
                ]);
                const open = pulls.map(p => ({ number: p.number, head: p.head.ref }));
                const ci = ci_by_branch(
                    [...in_progress.workflow_runs, ...recent.workflow_runs],
                    ci_workflows[repo] || ['ci']
                ) as Record<string, LivePr['ci']>;
                out.prs[repo] = Object.fromEntries(
                    pulls.map(p => [
                        p.number,
                        {
                            number: p.number,
                            head: p.head.ref,
                            labels: p.labels.map(l => l.name),
                            ci: ci[p.head.ref] ?? null
                        }
                    ])
                );
                out.runs.push(
                    ...(active_agent_runs(
                        repo,
                        [...in_progress.workflow_runs, ...queued.workflow_runs],
                        open
                    ) as LiveRun[])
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

interface CollectRun {
    id: number;
    status: string;
    conclusion: string | null;
    created_at: string;
    updated_at: string;
    html_url: string;
    event: string;
}

export interface CollectRuns {
    runs: CollectRun[];
    /** The steps of the newest finished run's first job, null when they couldn't be read. */
    steps: { name: string; status?: string; conclusion: string | null }[] | null;
}

/**
 * The Admin page's look at the hourly collect (#79): the last runs of `workflow` in `repo` and
 * the steps of the newest finished one (whether its Collect step ran or was skipped). Two
 * GitHub calls, cached a minute. The repo is public, so without GITHUB_READ_TOKEN it reads
 * GitHub unauthenticated. Throws on a GitHub error.
 */
export async function collect_runs(repo: string, workflow: string): Promise<CollectRuns> {
    'use cache';
    cacheLife({ stale: 60, revalidate: 60, expire: 300 });
    const token = process.env.GITHUB_READ_TOKEN || '';
    const answer = await get<{ workflow_runs: CollectRun[] }>(
        token,
        `/repos/${repo}/actions/workflows/${encodeURIComponent(workflow)}/runs?per_page=10`
    );
    const runs = answer.workflow_runs.map(r => ({
        id: r.id,
        status: r.status,
        conclusion: r.conclusion,
        created_at: r.created_at,
        updated_at: r.updated_at,
        html_url: r.html_url,
        event: r.event
    }));
    const last = runs.find(r => r.status === 'completed');
    let steps: CollectRuns['steps'] = null;
    if (last) {
        try {
            const jobs = await get<{ jobs: { steps?: NonNullable<CollectRuns['steps']> }[] }>(
                token,
                `/repos/${repo}/actions/runs/${last.id}/jobs`
            );
            steps = (jobs.jobs[0]?.steps || []).map(s => ({
                name: s.name,
                status: s.status,
                conclusion: s.conclusion
            }));
        } catch {
            // the runs alone still say how it went
        }
    }
    return { runs, steps };
}
