// Live reads from GitHub for the Admin page (#79): the hourly collect's runs, cached a minute.
// Server-only: GITHUB_READ_TOKEN (a classic token with `repo` and `read:project`, used only to
// read) must never reach the browser. Work's live runs and open PRs (#50) aren't read here any
// more: the boards' refresh copies them into InvokeDB (#81, lib/live-copy.mjs).
import 'server-only';
import { cacheLife } from 'next/cache';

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
