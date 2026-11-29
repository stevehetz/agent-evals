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

async function get<T>(token: string, path: string): Promise<T> {
    const res = await fetch(`${API}${path}`, {
        headers: {
            authorization: `Bearer ${token}`,
            accept: 'application/vnd.github+json',
            'x-github-api-version': '2022-11-28'
        }
    });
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
