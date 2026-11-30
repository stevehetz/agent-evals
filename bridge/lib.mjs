// Pure rules for the bridge (#43): which requests it accepts, the `claude -p` command it runs,
// and how Claude Code's stream-json output becomes the events the console reads. The server
// (bridge/server.mjs) does the I/O; everything here is tested in test/bridge.test.mjs.

import os from 'node:os';
import path from 'node:path';

export const MAX_PROMPT = 8000; // characters
/** Screenshots a message may carry (#99): these types, at most MAX_IMAGES, each MAX_IMAGE_BYTES decoded. */
export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
export const MAX_IMAGES = 4;
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // Claude's per-image limit
// 4 images of 5 MB as base64 (4/3 larger) is about 26.7 MB; with the prompt and the JSON, 28 MB
export const MAX_BODY = 28 * 1024 * 1024; // bytes
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// owner/name, neither part starting with a dot (so never `.` or `..`)
const REPO = /^[A-Za-z0-9_-][A-Za-z0-9_.-]*\/[A-Za-z0-9_-][A-Za-z0-9_.-]*$/;

/** The origins whose pages may call the bridge (CORS). */
export const DEFAULT_ORIGINS = ['https://console.stevehetzel.com', 'http://localhost:3000'];

/**
 * The bridge's own clones (#103), one per repo, reset to each repo's default branch on GitHub
 * every minute: never the owner's working checkouts in ~/dev (often on a branch, with
 * uncommitted work, and only as new as the last pull). Nobody edits them, so a reset loses
 * nothing.
 */
export const DEFAULT_MIRRORS = path.join(os.homedir(), '.console-bridge', 'repos');

/** The repos Claude may read, by default each a clone under the mirrors folder. */
export const DEFAULT_REPO_NAMES = ['invoke-db', 'agent-console', 'agent-pipeline', 'dash', 'workspace'].map(
    n => `stevehetzl/${n}`
);

/**
 * Repos Claude reads but never drafts issues for (#103): the owner's cross-project notes
 * (AGENTS.md, HANDOFF.md, and each project's handoff and planning docs in
 * projects/<project>/), which have no board or pipeline.
 */
export const NOTES_REPOS = new Set(['stevehetzl/workspace']);

/** The repos a draft may name: every repo but the notes. */
export const draft_repos = s => [...s.repos.keys()].filter(r => !NOTES_REPOS.has(r));

/**
 * The bridge's settings from its environment.
 * BRIDGE_OWNER: the Tailscale login allowed to call it (required).
 * BRIDGE_ORIGINS: comma-separated origins (default DEFAULT_ORIGINS).
 * BRIDGE_REPOS: comma-separated owner/name=path (default DEFAULT_REPO_NAMES, each in the
 * mirrors folder). Only paths in the mirrors folder are synced; others are left alone.
 * BRIDGE_MIRRORS: the folder of the bridge's own clones (default DEFAULT_MIRRORS, #103).
 * BRIDGE_SYNC_SECONDS: how often they're reset to GitHub (default 60, at least 15).
 * BRIDGE_PORT (default 8787), BRIDGE_MODEL (optional), BRIDGE_TIMEOUT_S (default 300).
 * BRIDGE_WORKDIR: the empty folder every turn runs in (default ~/.console-bridge/workspace, #63).
 * BRIDGE_CONVERSATIONS: where conversations are kept (default ~/.console-bridge/conversations,
 * #80); outside the work folder, which stays empty.
 */
export function settings(env = process.env) {
    const list = v =>
        String(v || '')
            .split(',')
            .map(s => s.trim())
            .filter(Boolean);
    const mirrors = path.resolve(String(env.BRIDGE_MIRRORS || '').trim() || DEFAULT_MIRRORS);
    const repos = env.BRIDGE_REPOS
        ? list(env.BRIDGE_REPOS).map(pair => {
              const at = pair.indexOf('=');
              if (at < 1) throw new Error(`BRIDGE_REPOS: ${pair} is not owner/name=path`);
              return [pair.slice(0, at).trim(), pair.slice(at + 1).trim()];
          })
        : DEFAULT_REPO_NAMES.map(r => [r, path.join(mirrors, r.split('/')[1])]);
    return {
        owner: String(env.BRIDGE_OWNER || '').trim(),
        origins: env.BRIDGE_ORIGINS ? list(env.BRIDGE_ORIGINS) : DEFAULT_ORIGINS,
        repos: new Map(repos.map(([r, p]) => [r, path.resolve(p)])),
        mirrors,
        sync_ms: Math.max(15, Number(env.BRIDGE_SYNC_SECONDS) || 60) * 1000,
        workdir: path.resolve(
            String(env.BRIDGE_WORKDIR || '').trim() || path.join(os.homedir(), '.console-bridge', 'workspace')
        ),
        conversations: path.resolve(
            String(env.BRIDGE_CONVERSATIONS || '').trim() ||
                path.join(os.homedir(), '.console-bridge', 'conversations')
        ),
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

/** How many bytes a (valid, padded) base64 string decodes to. */
export function base64_bytes(data) {
    const pad = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
    return (data.length / 4) * 3 - pad;
}

/**
 * A request's images checked (#99): an array of { media_type, data }, data being base64 with
 * no `data:` prefix. Throws with what's wrong.
 * @returns {{ media_type: string, data: string }[]}
 */
export function plan_images(images) {
    if (images === undefined || images === null) return [];
    if (!Array.isArray(images)) throw new Error('images must be an array');
    if (images.length > MAX_IMAGES) throw new Error(`at most ${MAX_IMAGES} images a message`);
    return images.map((img, i) => {
        const n = `image ${i + 1}`;
        if (!img || typeof img !== 'object') throw new Error(`${n} must be { media_type, data }`);
        if (!IMAGE_TYPES.includes(img.media_type)) throw new Error(`${n} must be PNG, JPEG, GIF or WebP`);
        const data = img.data;
        if (typeof data !== 'string' || !data || data.length % 4 !== 0 || !BASE64.test(data)) {
            throw new Error(`${n} is not valid base64`);
        }
        if (base64_bytes(data) > MAX_IMAGE_BYTES) throw new Error(`${n} is over ${MAX_IMAGE_BYTES / 1024 / 1024} MB`);
        return { media_type: img.media_type, data };
    });
}

/**
 * A /plan request body checked: { prompt, images?, conversation_id?, session_id? }. No repo:
 * Claude works out which of the bridge's repos the owner means (#63). A conversation_id
 * continues that conversation (#80; its own session is resumed); without one a new
 * conversation starts, resuming session_id when given. The prompt may be empty when there are
 * images (#99, `plan_images`). Throws with what's wrong.
 * @returns {{ prompt: string, images: { media_type: string, data: string }[], session_id: string | null, conversation_id: string | null }}
 */
export function plan_request(body) {
    if (!body || typeof body !== 'object') throw new Error('expected a JSON object');
    const prompt = String(body.prompt || '').trim();
    const images = plan_images(body.images);
    if (!prompt && !images.length) throw new Error('prompt is empty');
    if (prompt.length > MAX_PROMPT) throw new Error(`prompt is over ${MAX_PROMPT} characters`);
    const session_id = body.session_id ? String(body.session_id) : null;
    if (session_id && !UUID.test(session_id)) throw new Error('session_id must be a UUID');
    const conversation_id = body.conversation_id ? String(body.conversation_id) : null;
    if (conversation_id && !UUID.test(conversation_id)) throw new Error('conversation_id must be a UUID');
    return { prompt, images, session_id, conversation_id };
}

/** A Claude Code permission rule for everything under an absolute folder: `//abs/path/**`. */
const under = (tool, dir) => `${tool}(/${dir.replace(/\/+$/, '')}/**)`;

/**
 * The tools Claude gets: reading the repos' checkouts and listing or viewing issues, nothing
 * else. Every turn runs in an empty folder (`workdir`), and the file tools are allowed only
 * under each repo's checkout, by absolute path: a bare `Read` would allow any file on the Mac
 * mini (`~/.ssh`, other projects' secrets), and dontAsk denies what isn't allowed. Shell reads
 * (`cat`) follow the same Read rules.
 */
export const TOOLS = ['Read', 'Grep', 'Glob', 'Bash'];
export const BASH_ALLOWED = ['Bash(gh issue list:*)', 'Bash(gh issue view:*)'];
export function allowed_tools(s) {
    const files = [...s.repos.values()].flatMap(dir => ['Read', 'Grep', 'Glob'].map(t => under(t, dir)));
    return [...files, ...BASH_ALLOWED];
}
/**
 * Files that may hold secrets are never read, in any repo. Absolute (`//**`): a relative
 * `**` only matches under the working folder, which holds nothing (checked 2026-11-29: the
 * relative rules let a turn from the work folder read a repo's `.env.local`).
 */
export const DENIED = [
    'Read(//**/.env*)',
    'Read(//**/*.pem)',
    'Read(//**/*.key)',
    'Read(//**/config/**)',
    'Read(//**/secrets/**)',
    'Read(//**/.git/**)'
];

/** Whether a repo's folder is one of the bridge's own clones (in the mirrors folder). */
export const is_mirror = (dir, s) => path.dirname(path.resolve(dir)) === s.mirrors;

/**
 * The git commands (argument lists) that bring one of the bridge's clones up to date with its
 * repo's default branch on GitHub (#103), or [] for a folder that isn't one (a BRIDGE_REPOS
 * path elsewhere, left alone). A missing clone is made shallow; an existing one is fetched and
 * reset hard, and anything untracked removed: nobody works in these folders, so nothing is lost.
 */
export function sync_commands(repo, dir, s, exists) {
    if (!REPO.test(repo) || !is_mirror(dir, s)) return [];
    if (!exists) {
        return [
            ['clone', '--quiet', '--depth', '1', '--single-branch', `https://github.com/${repo}.git`, dir]
        ];
    }
    return [
        ['-C', dir, 'fetch', '--quiet', '--depth', '1', '--prune', 'origin'],
        ['-C', dir, 'reset', '--quiet', '--hard', 'origin/HEAD'],
        ['-C', dir, 'clean', '--quiet', '-fdx']
    ];
}

/** The repos and their checkouts, for the system prompt's {repos}; notes repos say so. */
export function repo_list(s) {
    return [...s.repos]
        .map(([repo, dir]) => `- ${repo}: ${dir}${NOTES_REPOS.has(repo) ? ' (the owner\'s notes: read only, no drafts)' : ''}`)
        .join('\n');
}

/**
 * The `claude` arguments for a planning turn (a new conversation, or `--resume` of one). The
 * prompt is not among them: it goes on stdin (`claude_stdin`), so a prompt starting with `-` (a
 * Markdown list) can't be read as an option. A turn with images (#99) reads its stdin as
 * stream-json: one user message.
 */
export function claude_args({ session_id, images }, s, system_prompt) {
    const args = [
        '-p',
        '--output-format',
        'stream-json',
        '--verbose',
        '--include-partial-messages',
        ...(images?.length ? ['--input-format', 'stream-json'] : []),
        '--tools',
        TOOLS.join(','),
        '--allowedTools',
        ...allowed_tools(s),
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
        system_prompt.replaceAll('{repos}', repo_list(s))
    ];
    if (s.model) args.push('--model', s.model);
    if (session_id) args.push('--resume', session_id);
    return args;
}

/**
 * What a turn writes on claude's stdin before closing it: the prompt as plain text, or for a
 * turn with images (#99, `--input-format stream-json`) one user message, the images first, then
 * the prompt (left out when empty: the API refuses an empty text block).
 */
export function claude_stdin({ prompt, images }) {
    if (!images?.length) return prompt;
    const content = [
        ...images.map(({ media_type, data }) => ({ type: 'image', source: { type: 'base64', media_type, data } })),
        ...(prompt ? [{ type: 'text', text: prompt }] : [])
    ];
    return `${JSON.stringify({ type: 'user', message: { role: 'user', content } })}\n`;
}

/** "1 screenshot" / "3 screenshots". */
export function screenshots(n) {
    return `${n} screenshot${n === 1 ? '' : 's'}`;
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
 * strings; malformed drafts are dropped, and a repo outside `known` (the bridge's repos, when
 * given) becomes null. [] when there are none.
 * @param {Iterable<string>} [known]
 */
export function extract_drafts(text, known) {
    const repos = known ? new Set(known) : null;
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
            repo:
                typeof d.repo === 'string' && REPO.test(d.repo) && (!repos || repos.has(d.repo))
                    ? d.repo
                    : null,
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

// Conversations (#80): the bridge keeps each one as a JSON file in `s.conversations`, next to
// the Claude Code session it resumes, so the panel can list them and open any of them from any
// of the owner's devices. Their text (what Claude read in private repos, the owner's plans)
// stays on this Mac, reachable only over the tailnet like the rest of the bridge.

/** How long a title is: the first line of the first message, clipped. */
export const TITLE_MAX = 80;

/** Whether an id is a conversation's (a UUID), so it's safe as a file name. */
export function is_conversation_id(id) {
    return typeof id === 'string' && UUID.test(id);
}

/** A conversation's title: the first non-empty line of its first message, clipped. */
export function conversation_title(prompt) {
    const line =
        String(prompt || '')
            .split('\n')
            .map(l => l.trim())
            .find(Boolean) || 'Untitled';
    return line.length > TITLE_MAX ? `${line.slice(0, TITLE_MAX - 1).trimEnd()}…` : line;
}

/** A new, empty conversation. */
export function new_conversation(id, now) {
    const at = new Date(now).toISOString();
    return { id, title: '', created_at: at, updated_at: at, session_id: null, turns: [] };
}

/**
 * A conversation with a turn begun: the owner's message, and Claude's reply, empty until the
 * events fill it in (`record_event`). The first message gives the title. Of the message's
 * images (#99) only how many is kept, never their data.
 */
export function begin_turn(conv, prompt, now, images = 0) {
    const at = new Date(now).toISOString();
    return {
        ...conv,
        title: conv.title || conversation_title(prompt || (images ? screenshots(images) : '')),
        updated_at: at,
        turns: [
            ...conv.turns,
            { role: 'you', text: prompt, ...(images ? { images } : {}), at },
            { role: 'claude', text: '', tools: [], drafts: [], error: null, cost_usd: null, at }
        ]
    };
}

/**
 * A conversation with one of the events the bridge streams to the console recorded in its last
 * turn, Claude's reply; the session id is kept for the next `--resume`.
 */
export function record_event(conv, event) {
    let next = conv;
    if ((event.type === 'session' || event.type === 'result') && event.session_id) {
        next = { ...next, session_id: event.session_id };
    }
    const last = next.turns[next.turns.length - 1];
    if (!last || last.role !== 'claude') return next;
    let t = last;
    if (event.type === 'text') t = { ...t, text: t.text + event.delta };
    else if (event.type === 'tool') t = { ...t, tools: [...t.tools, `${event.name} ${event.detail}`.trim()] };
    else if (event.type === 'denied') t = { ...t, tools: [...t.tools, `${event.name}: not allowed`] };
    else if (event.type === 'drafts') t = { ...t, drafts: event.drafts };
    else if (event.type === 'result') {
        t = {
            ...t,
            text: event.text || t.text,
            error: event.is_error ? 'Claude stopped with an error' : t.error,
            cost_usd: event.cost_usd ?? null
        };
    } else if (event.type === 'error') t = { ...t, error: event.message };
    if (t === last) return next;
    return { ...next, turns: [...next.turns.slice(0, -1), t] };
}

/**
 * A conversation read back from its file: null unless it has the shape `new_conversation`
 * makes (a file edited by hand, or cut short, is skipped rather than served).
 */
export function parse_conversation(text) {
    let c;
    try {
        c = JSON.parse(text);
    } catch {
        return null;
    }
    if (!c || typeof c !== 'object' || !is_conversation_id(c.id) || !Array.isArray(c.turns)) return null;
    if (typeof c.created_at !== 'string' || typeof c.updated_at !== 'string') return null;
    return c;
}

/** The list the panel shows: newest activity first, each with its title, dates and message count. */
export function conversation_list(convs, limit = 200) {
    return convs
        .filter(Boolean)
        .map(c => ({
            id: c.id,
            title: c.title || 'Untitled',
            created_at: c.created_at,
            updated_at: c.updated_at,
            messages: c.turns.filter(t => t.role === 'you').length
        }))
        .sort((a, b) => (a.updated_at < b.updated_at ? 1 : a.updated_at > b.updated_at ? -1 : 0))
        .slice(0, limit);
}
