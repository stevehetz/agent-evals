// Filing the Agent panel's draft issues on GitHub (#45): the checks every Create goes through,
// the links between drafts of one plan, and the GitHub call. Pure but for `file_issue`, which
// takes its `fetch`; tested in test/issue-create.test.mjs. The Server Action
// (lib/issue-actions.ts) supplies the session and the boards' repos.

export const AGENT_LABEL = 'agent';
const MAX_TITLE = 256;
const MAX_BODY = 60000;
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/** The repos on the boards (the stored `board_items` rows' `repo`), lowercase → as spelled. */
export function board_repos(rows) {
    const out = new Map();
    for (const r of rows || []) {
        const repo = typeof r?.repo === 'string' ? r.repo.trim() : '';
        if (REPO.test(repo) && !out.has(repo.toLowerCase())) out.set(repo.toLowerCase(), repo);
    }
    return out;
}

/**
 * Checks a draft before it's filed: someone signed in (`session`, the owner's or null), a repo
 * on one of the boards (`repos`, from `board_repos`; never only what the browser sent), a
 * title. Returns `{ ok: true, issue: { repo, title, body, labels } }`, with `agent` added for
 * "hand to agents", or `{ ok: false, error }`.
 */
export function check_draft(draft, { session, repos }) {
    if (!session?.login || !session?.token) return { ok: false, error: 'Sign in as the owner to create issues.' };
    const d = draft && typeof draft === 'object' ? draft : {};
    const asked = typeof d.repo === 'string' ? d.repo.trim() : '';
    if (!asked) return { ok: false, error: 'The draft names no repo.' };
    const repo = REPO.test(asked) ? repos?.get(asked.toLowerCase()) : undefined;
    if (!repo) return { ok: false, error: `${asked} isn’t on any of the boards.` };
    const title = typeof d.title === 'string' ? d.title.trim() : '';
    if (!title) return { ok: false, error: 'The draft has no title.' };
    if (title.length > MAX_TITLE) return { ok: false, error: `The title is over ${MAX_TITLE} characters.` };
    const body = typeof d.body === 'string' ? d.body : '';
    if (body.length > MAX_BODY) return { ok: false, error: `The body is over ${MAX_BODY} characters.` };
    const labels = [];
    for (const l of Array.isArray(d.labels) ? d.labels : []) {
        const label = typeof l === 'string' ? l.trim() : '';
        if (label && label.length <= 50 && !labels.includes(label)) labels.push(label);
    }
    // Only the toggle hands it to the agents: an `agent` label in the draft itself doesn't
    const without = labels.filter(l => l.toLowerCase() !== AGENT_LABEL);
    if (d.agent === true) without.push(AGENT_LABEL);
    return { ok: true, issue: { repo, title, body, labels: without } };
}

/**
 * Fills in a draft's links to other drafts of its plan: `#draft-N` (the plan's Nth draft, as
 * shown) becomes `owner/name#number` once that one is created (`created[N - 1]`, or null).
 * Returns the body and the drafts it names that aren't created yet (`missing`, 1-based).
 */
export function fill_refs(body, created) {
    const missing = [];
    const text = String(body || '').replace(/#draft-(\d+)\b/g, (whole, n) => {
        const c = created?.[Number(n) - 1];
        if (c?.repo && c?.number) return `${c.repo}#${c.number}`;
        if (!missing.includes(Number(n))) missing.push(Number(n));
        return whole;
    });
    return { body: text, missing };
}

/**
 * Which cards "Create all" files, in the order shown: the checked ones not created yet. A retry
 * runs it again, so drafts already created are skipped, never filed twice.
 */
export function to_create(cards) {
    return (cards || []).flatMap((c, i) => (c.include && !c.created ? [i] : []));
}

/**
 * Files the checked issue (`check_draft`'s) with the owner's token. Never retried: a retry
 * after GitHub created it would file it twice. First looks for an open issue with the same
 * title the owner opened in the last day, so a Create whose answer was lost doesn't file it
 * again; that one gets the asked-for labels it lacks (`agent` above all: "hand to agents" on a
 * draft filed before must still hand it over). Returns `{ ok: true, repo, number, url, existing }`
 * or `{ ok: false, error }`.
 */
export async function file_issue({ issue, session, fetch: f = fetch, now = Date.now() }) {
    const headers = {
        authorization: `Bearer ${session.token}`,
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28'
    };
    const api = `https://api.github.com/repos/${issue.repo}/issues`;
    try {
        const since = new Date(now - 24 * 3600 * 1000).toISOString();
        const q = new URLSearchParams({ state: 'open', creator: session.login, since, per_page: '100' });
        const seen = await f(`${api}?${q}`, { headers });
        if (seen.ok) {
            const same = (await seen.json()).find(i => !i.pull_request && i.title === issue.title);
            if (same) return add_missing_labels({ api, headers, issue, same, f });
        }
        const res = await f(api, {
            method: 'POST',
            headers: { ...headers, 'content-type': 'application/json' },
            body: JSON.stringify({ title: issue.title, body: issue.body, labels: issue.labels })
        });
        if (!res.ok) return { ok: false, error: github_error(res.status, await res.json().catch(() => ({}))) };
        const made = await res.json();
        return { ok: true, repo: issue.repo, number: made.number, url: made.html_url, existing: false };
    } catch {
        return { ok: false, error: 'Couldn’t reach GitHub. Try again.' };
    }
}

/**
 * The already-filed path: adds the labels `issue` asks for that `same` (GitHub's issue) lacks,
 * with the call the `agent` toggle makes. A refusal is an error naming the issue, so a retry
 * finds it again and tries the labels once more.
 */
async function add_missing_labels({ api, headers, issue, same, f }) {
    const done = { ok: true, repo: issue.repo, number: same.number, url: same.html_url, existing: true };
    const has = new Set((same.labels || []).map(l => String(typeof l === 'string' ? l : l?.name).toLowerCase()));
    const missing = issue.labels.filter(l => !has.has(l.toLowerCase()));
    if (!missing.length) return done;
    const res = await f(`${api}/${same.number}/labels`, {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({ labels: missing })
    });
    if (res.ok) return done;
    const why = github_error(res.status, await res.json().catch(() => ({})));
    return { ok: false, error: `Already filed as ${issue.repo}#${same.number}, but adding ${missing.join(', ')} failed: ${why}` };
}

/** A GitHub refusal in plain words (no token, no headers: only its status and message). */
export function github_error(status, body) {
    const said = typeof body?.message === 'string' ? body.message.slice(0, 200) : '';
    if (status === 401) return 'GitHub refused the sign-in. Sign out and in again.';
    if (status === 403 || status === 404) {
        return `GitHub won’t let this sign-in file issues there (HTTP ${status}${said ? `: ${said}` : ''}).`;
    }
    if (status === 410) return 'Issues are turned off in that repo.';
    return `GitHub answered HTTP ${status}${said ? `: ${said}` : ''}.`;
}
