// A small GitHub API client: REST with paging, GraphQL, and job logs. The token is
// GITHUB_TOKEN, or the local `gh` login's.

import { execFileSync } from 'node:child_process';

const API = 'https://api.github.com';

export function github_token() {
    if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN;
    try {
        return execFileSync('gh', ['auth', 'token'], { encoding: 'utf8' }).trim();
    } catch {
        throw new Error('No GitHub token: set GITHUB_TOKEN or sign in with `gh auth login`');
    }
}

export class GitHub {
    constructor(token = github_token()) {
        this.token = token;
        this.calls = 0;
    }

    async request(path, { accept = 'application/vnd.github+json', method = 'GET', body } = {}) {
        for (let attempt = 1; ; attempt++) {
            this.calls++;
            const res = await fetch(path.startsWith('http') ? path : `${API}${path}`, {
                method,
                headers: {
                    authorization: `Bearer ${this.token}`,
                    accept,
                    'x-github-api-version': '2022-11-28',
                    ...(body ? { 'content-type': 'application/json' } : {})
                },
                body: body ? JSON.stringify(body) : undefined
            });
            if (res.status >= 500 && attempt < 3) {
                await sleep(1000 * attempt);
                continue;
            }
            return res;
        }
    }

    async json(path) {
        const res = await this.request(path);
        if (!res.ok) throw new Error(`GET ${path}: HTTP ${res.status} ${await res.text()}`);
        return res.json();
    }

    /**
     * Pages through a list endpoint (newest first for workflow runs), `key` naming the array
     * in the answer. `stop(item)` true ends the listing at that item.
     */
    async list(path, key, stop = () => false) {
        const out = [];
        const sep = path.includes('?') ? '&' : '?';
        for (let page = 1; ; page++) {
            const body = await this.json(`${path}${sep}per_page=100&page=${page}`);
            const items = key ? body[key] : body;
            for (const item of items) {
                if (stop(item)) return out;
                out.push(item);
            }
            if (items.length < 100) return out;
        }
    }

    async graphql(query, variables) {
        const res = await this.request('/graphql', { method: 'POST', body: { query, variables } });
        const body = await res.json();
        if (!res.ok || body.errors) {
            throw new Error(`GraphQL: ${JSON.stringify(body.errors || body).slice(0, 500)}`);
        }
        return body.data;
    }

    /** A job's log as text, or null when GitHub no longer has it. */
    async job_log(repo, job_id) {
        const res = await this.request(`/repos/${repo}/actions/jobs/${job_id}/logs`);
        if (res.status === 404 || res.status === 410) return null;
        if (!res.ok) throw new Error(`log of job ${job_id}: HTTP ${res.status}`);
        return res.text();
    }
}

export function sleep(ms) {
    return new Promise(r => setTimeout(r, ms));
}

/** Runs `fn` over `items`, `limit` at a time, keeping the order of the answers. */
export async function map_limit(items, limit, fn) {
    const out = new Array(items.length);
    let next = 0;
    const worker = async () => {
        while (next < items.length) {
            const i = next++;
            out[i] = await fn(items[i], i);
        }
    };
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
    return out;
}
