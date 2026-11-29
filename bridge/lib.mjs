// Pure rules for the bridge (#43): which requests it accepts, the `claude -p` command it runs,
// and how Claude Code's stream-json output becomes the events the console reads. The server
// (bridge/server.mjs) does the I/O; everything here is tested in test/bridge.test.mjs.

import os from 'node:os';
import path from 'node:path';

export const MAX_PROMPT = 8000; // characters
export const MAX_BODY = 16 * 1024; // bytes
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// owner/name, neither part starting with a dot (so never `.` or `..`)
const REPO = /^[A-Za-z0-9_-][A-Za-z0-9_.-]*\/[A-Za-z0-9_-][A-Za-z0-9_.-]*$/;

/** The origins whose pages may call the bridge (CORS). */
export const DEFAULT_ORIGINS = ['https://console.stevehetzel.com', 'http://localhost:3000'];

/** The repos Claude may plan in, and their checkouts on this Mac. */
export const DEFAULT_REPOS = ['invokedb', 'agent-console', 'agent-pipeline', 'dash'].map(n => [
    `stevehetzl/${n}`,
    path.join(os.homedir(), 'dev', n)
]);

/**
 * The bridge's settings from its environment.
 * BRIDGE_OWNER: the Tailscale login allowed to call it (required).
 * BRIDGE_ORIGINS: comma-separated origins (default DEFAULT_ORIGINS).
 * BRIDGE_REPOS: comma-separated owner/name=path (default DEFAULT_REPOS).
 * BRIDGE_PORT (default 8787), BRIDGE_MODEL (optional), BRIDGE_TIMEOUT_S (default 300).
 */
export function settings(env = process.env) {
    const list = v =>
        String(v || '')
            .split(',')
            .map(s => s.trim())
            .filter(Boolean);
    const repos = env.BRIDGE_REPOS
        ? list(env.BRIDGE_REPOS).map(pair => {
              const at = pair.indexOf('=');
              if (at < 1) throw new Error(`BRIDGE_REPOS: ${pair} is not owner/name=path`);
              return [pair.slice(0, at).trim(), pair.slice(at + 1).trim()];
          })
        : DEFAULT_REPOS;
    return {
        owner: String(env.BRIDGE_OWNER || '').trim(),
        origins: env.BRIDGE_ORIGINS ? list(env.BRIDGE_ORIGINS) : DEFAULT_ORIGINS,
        repos: new Map(repos),
        port: Number(env.BRIDGE_PORT) || 8787,
        model: String(env.BRIDGE_MODEL || '').trim() || null,
        timeout_ms: (Number(env.BRIDGE_TIMEOUT_S) || 300) * 1000
    };
}

/** CORS headers for an allowed origin; none for any other. */
export function cors_headers(origin, s) {
    if (!origin || !s.origins.includes(origin)) return {};
    return {
        'access-control-allow-origin': origin,
        'access-control-allow-methods': 'GET, POST, OPTIONS',
        'access-control-allow-headers': 'content-type',
        'access-control-max-age': '600',
        // A public page calling a private (tailnet) address: Chrome's private network checks
        // want this on the preflight
        'access-control-allow-private-network': 'true',
        vary: 'Origin'
    };
}

/**
 * Whether a request may use the bridge: `tailscale serve` sets Tailscale-User-Login to the
 * tailnet user making the request, and it must be the owner. A browser request must also come
 * from an allowed origin. Returns null when allowed, else the reason (for a 403).
 * @param {Record<string, string | undefined>} headers lower-case header names
 */
export function refuse(headers, s) {
    if (!s.owner) return 'BRIDGE_OWNER is not set';
    const login = headers['tailscale-user-login'];
    if (!login) return 'not a Tailscale request';
    if (login.toLowerCase() !== s.owner.toLowerCase()) return 'not the owner';
    const origin = headers.origin;
    if (origin && !s.origins.includes(origin)) return 'origin not allowed';
    return null;
}

/**
 * A /plan request body checked: { repo, prompt, session_id? }. Throws with what's wrong.
 * @returns {{ repo: string, cwd: string, prompt: string, session_id: string | null }}
 */
export function plan_request(body, s) {
    if (!body || typeof body !== 'object') throw new Error('expected a JSON object');
    const repo = String(body.repo || '');
    if (!REPO.test(repo)) throw new Error('repo must be owner/name');
    const cwd = s.repos.get(repo);
    if (!cwd) throw new Error(`repo ${repo} is not one the bridge plans in`);
    const prompt = String(body.prompt || '').trim();
    if (!prompt) throw new Error('prompt is empty');
    if (prompt.length > MAX_PROMPT) throw new Error(`prompt is over ${MAX_PROMPT} characters`);
    const session_id = body.session_id ? String(body.session_id) : null;
    if (session_id && !UUID.test(session_id)) throw new Error('session_id must be a UUID');
    return { repo, cwd, prompt, session_id };
}

/**
 * The tools Claude gets: reading the repo and listing or viewing its issues, nothing else. The
 * file tools are scoped to the checkout (`./**`): a bare `Read` would allow any file on the Mac
 * mini (`~/.ssh`, other projects' secrets), and dontAsk denies what isn't allowed.
 */
export const TOOLS = ['Read', 'Grep', 'Glob', 'Bash'];
export const ALLOWED = ['Read(./**)', 'Grep(./**)', 'Glob(./**)', 'Bash(gh issue list:*)', 'Bash(gh issue view:*)'];
/** Files that may hold secrets are never read, in any repo. */
export const DENIED = [
    'Read(**/.env*)',
    'Read(**/*.pem)',
    'Read(**/*.key)',
    'Read(**/config/**)',
    'Read(**/secrets/**)',
    'Read(**/.git/**)'
];

/**
 * The `claude` arguments for a planning turn (a new conversation, or `--resume` of one). The
 * prompt is not among them: it goes on stdin, so a prompt starting with `-` (a Markdown list)
 * can't be read as an option.
 */
export function claude_args({ session_id, repo }, s, system_prompt) {
    const args = [
        '-p',
        '--output-format',
        'stream-json',
        '--verbose',
        '--include-partial-messages',
        '--tools',
        TOOLS.join(','),
        '--allowedTools',
        ...ALLOWED,
        '--disallowedTools',
        ...DENIED,
        // Anything not allowed is denied, never asked about (there's no one to ask)
        '--permission-mode',
        'dontAsk',
        // No user or project settings (they could allow more), no MCP servers
        '--setting-sources',
        '',
        '--strict-mcp-config',
        '--append-system-prompt',
        system_prompt.replaceAll('{repo}', repo)
    ];
    if (s.model) args.push('--model', s.model);
    if (session_id) args.push('--resume', session_id);
    return args;
}

/**
 * One line of Claude Code's stream-json output as the events the console gets (often none):
 * { type: 'session', session_id } once, { type: 'text', delta } as text streams,
 * { type: 'tool', name, detail } when Claude uses a tool, { type: 'denied', name } when a tool
 * was refused, and { type: 'result', session_id, text, is_error, cost_usd } at the end.
 */
export function stream_events(line) {
    let msg;
    try {
        msg = JSON.parse(line);
    } catch {
        return [];
    }
    if (!msg || typeof msg !== 'object') return [];
    if (msg.type === 'system' && msg.subtype === 'init' && msg.session_id) {
        return [{ type: 'session', session_id: msg.session_id }];
    }
    if (msg.type === 'stream_event') {
        const e = msg.event || {};
        if (e.type === 'content_block_delta' && e.delta?.type === 'text_delta' && e.delta.text) {
            return [{ type: 'text', delta: e.delta.text }];
        }
        return [];
    }
    if (msg.type === 'assistant') {
        return (msg.message?.content || [])
            .filter(b => b.type === 'tool_use')
            .map(b => ({ type: 'tool', name: b.name, detail: tool_detail(b) }));
    }
    if (msg.type === 'system' && msg.subtype === 'permission_denied') {
        return [{ type: 'denied', name: msg.tool_name || msg.name || 'a tool' }];
    }
    if (msg.type === 'result') {
        return [
            {
                type: 'result',
                session_id: msg.session_id || null,
                text: typeof msg.result === 'string' ? msg.result : '',
                is_error: Boolean(msg.is_error),
                cost_usd: typeof msg.total_cost_usd === 'number' ? msg.total_cost_usd : null
            }
        ];
    }
    return [];
}

/** A short, safe description of a tool call: the file, pattern or command, clipped. */
function tool_detail(block) {
    const i = block.input || {};
    const v = i.file_path || i.pattern || i.command || i.path || '';
    return String(v).slice(0, 120);
}

/**
 * The draft issues in Claude's final text: the JSON array in the last ```issue-drafts fence
 * (the system prompt asks for it). Each draft keeps only title, body, labels and repo, all
 * strings; malformed drafts are dropped. [] when there are none.
 */
export function extract_drafts(text) {
    const fences = [...String(text || '').matchAll(/```issue-drafts\s*\n([\s\S]*?)```/g)];
    if (!fences.length) return [];
    let list;
    try {
        list = JSON.parse(fences[fences.length - 1][1]);
    } catch {
        return [];
    }
    if (!Array.isArray(list)) return [];
    return list
        .filter(d => d && typeof d.title === 'string' && d.title.trim() && typeof d.body === 'string')
        .map(d => ({
            repo: typeof d.repo === 'string' && REPO.test(d.repo) ? d.repo : null,
            title: d.title.trim().slice(0, 256),
            body: d.body,
            labels: Array.isArray(d.labels)
                ? d.labels.filter(l => typeof l === 'string' && l.trim()).map(l => l.trim())
                : []
        }));
}

/** One server-sent event. */
export function sse(event) {
    return `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}
