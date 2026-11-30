// Pure rules for the app's first write (#39): the owner toggles the `agent` label on an open
// issue from the Work table, which hands it to the agents (or takes it back). Who may (the
// owner's session, checked again by the Server Action), on what (an open issue on the boards
// Work read, never a repo sent by the browser alone), the GitHub call and its failures. The
// Server Action is app/work-actions.ts, the toggle components/agent-toggle.tsx. Nothing here
// writes to InvokeDB.

/** The label the toggle adds or removes: the one that queues an issue for the agents. */
export const AGENT_LABEL = 'agent';

/**
 * Whether a Work row gets the toggle: an open issue (not a PR, not a draft) with its repo and
 * number. The page also needs the owner signed in; that's checked apart.
 * @param {{ kind?: string | null, state?: string | null, repo?: string | null, number?: number | string | null }} row
 */
export function can_toggle(row) {
    if (!row || row.kind !== 'issue') return false;
    if (String(row.state || 'open').toLowerCase() !== 'open') return false;
    return typeof row.repo === 'string' && /^[\w.-]+\/[\w.-]+$/.test(row.repo) && Number(row.number) > 0;
}

/** Whether a row has the `agent` label. */
export function has_agent_label(row) {
    return String(row?.labels || '')
        .split(',')
        .some(l => l.trim() === AGENT_LABEL);
}

/**
 * What the Server Action may do with a request: `{ ok: true, repo, number, add }` when the
 * session is the owner's and (repo, number) is an open issue among the board rows, else
 * `{ ok: false, error }` with a short message for the row. The repo is matched exactly (as the
 * boards name it) and `add` must be a boolean, so a forged or malformed request writes nothing.
 * @param {{
 *   session: { login: string, token: string } | null,
 *   owner: string,
 *   rows: any[],
 *   repo: unknown,
 *   number: unknown,
 *   add: unknown
 * }} o
 * @returns {{ ok: true, repo: string, number: number, add: boolean } | { ok: false, error: string }}
 */
export function check_toggle({ session, owner, rows, repo, number, add }) {
    const login = session?.login;
    if (!session?.token || typeof login !== 'string' || !owner || login.toLowerCase() !== owner.toLowerCase()) {
        return { ok: false, error: 'Sign in as the owner to change labels.' };
    }
    if (typeof repo !== 'string' || typeof add !== 'boolean' || !Number.isInteger(number) || Number(number) <= 0) {
        return { ok: false, error: 'That isn’t an issue on the boards.' };
    }
    const item = (rows || []).find(r => r && r.repo === repo && Number(r.number) === number && r.kind === 'issue');
    if (!item) return { ok: false, error: 'That isn’t an issue on the boards.' };
    if (!can_toggle(item)) return { ok: false, error: 'Only open issues can be handed to the agents.' };
    return { ok: true, repo, number: /** @type {number} */ (number), add };
}

/**
 * The GitHub REST call that adds or removes the label.
 * @param {{ repo: string, number: number, add: boolean }} o
 * @returns {{ method: 'POST' | 'DELETE', path: string, body?: { labels: string[] } }}
 */
export function label_request({ repo, number, add }) {
    const [owner, name] = repo.split('/').map(encodeURIComponent);
    const base = `/repos/${owner}/${name}/issues/${number}/labels`;
    return add
        ? { method: 'POST', path: base, body: { labels: [AGENT_LABEL] } }
        : { method: 'DELETE', path: `${base}/${encodeURIComponent(AGENT_LABEL)}` };
}

/**
 * What GitHub's answer means: null when it took the change, else a short message for the row.
 * A removal answered 404 with the message "Label does not exist" means the label wasn't there,
 * which is the state asked for; any other 404 ("Not Found") means the token can't see the repo
 * or the issue (with the `public_repo` scope, every private repo), so it's a refusal.
 * @param {number} status
 * @param {boolean} add
 * @param {unknown} [message] the `message` of GitHub's JSON answer, if any
 * @returns {string | null}
 */
export function label_error(status, add, message) {
    if (status >= 200 && status < 300) return null;
    if (status === 404 && !add && is_missing_label(message)) return null;
    if (status === 401) return 'GitHub refused the sign-in; sign in again.';
    if (status === 403 || status === 404) return 'GitHub refused: no write access to that repo.';
    if (status === 410) return 'GitHub says that issue is gone.';
    if (status === 422) return 'GitHub refused the label.';
    if (status === 429) return 'GitHub is rate-limiting; try again in a minute.';
    return 'GitHub didn’t take the change; nothing changed.';
}

/**
 * Whether GitHub's 404 message says the label isn't on the issue (not that the repo is hidden).
 * @param {unknown} message
 */
function is_missing_label(message) {
    return typeof message === 'string' && /^label does not exist$/i.test(message.trim());
}

/** How long the row keeps showing a toggle the copy of the boards hasn't caught up with yet. */
export const PENDING_MS = 3 * 60_000;

/**
 * Whether the row shows `agent`: the toggle's own answer while it's newer than the copy of
 * the boards (and younger than PENDING_MS), else the copy's.
 * @param {boolean} from_copy
 * @param {{ has: boolean, at: number } | null | undefined} toggled
 * @param {number} now
 */
export function shown_has(from_copy, toggled, now) {
    if (!toggled || now - toggled.at >= PENDING_MS) return from_copy;
    return toggled.has;
}
