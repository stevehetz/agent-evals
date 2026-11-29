// Pure rules for the Agent panel's chat (#80): a reply built up from the bridge's events (its
// text and steps in the order they ran), a stored conversation as the chat's turns, the
// messages queued while Claude works, the conversation list, how tall the message box is, the
// owner's earlier messages for ↑ / ↓, and the slash commands. The component (components/agent-chat.tsx)
// does the fetching and the DOM; this is tested in test/agent-chat.test.mjs.

/** The longest message the bridge takes (bridge/lib.mjs MAX_PROMPT). */
export const MAX_PROMPT = 8000;

/**
 * @typedef {{ repo: string | null, title: string, labels: string[], body: string }} Draft
 * @typedef {{ kind: 'text' | 'step', text: string }} Part
 * @typedef {{ role: 'you' | 'claude', text: string, parts: Part[], drafts: Draft[], error?: string, done: boolean }} Turn
 */

/**
 * A reply's parts with one more piece of Claude's text or one more step: text that follows
 * text joins it, so the parts alternate the way they ran (bridge/lib.mjs keeps the same shape).
 * @param {Part[]} parts
 * @param {'text' | 'step'} kind
 * @param {string} text
 * @returns {Part[]}
 */
export function add_part(parts, kind, text) {
    if (!text) return parts;
    const last = parts[parts.length - 1];
    if (kind === 'text' && last?.kind === 'text') return [...parts.slice(0, -1), { kind, text: last.text + text }];
    return [...parts, { kind, text }];
}

/** A tool event as the step it shows: `Read /a.md`, `Bash: not allowed`. */
export function step_text(e) {
    if (e.type === 'denied') return `${e.name}: not allowed`;
    return `${e.name} ${e.detail ?? ''}`.trim();
}

/**
 * Claude's reply with one of the bridge's events applied (bridge/README.md, "API"); events
 * that don't change a reply (session, conversation) leave it as it was.
 * @param {Turn} t
 * @returns {Turn}
 */
export function apply_event(t, e) {
    if (e.type === 'text') return { ...t, text: t.text + e.delta, parts: add_part(t.parts, 'text', e.delta) };
    if (e.type === 'tool' || e.type === 'denied') return { ...t, parts: add_part(t.parts, 'step', step_text(e)) };
    if (e.type === 'drafts') return { ...t, drafts: Array.isArray(e.drafts) ? e.drafts : [] };
    if (e.type === 'result') {
        // The result's text is the whole reply; it becomes a part only when none streamed
        const streamed = t.parts.some(p => p.kind === 'text');
        return {
            ...t,
            text: e.text || t.text,
            parts: streamed ? t.parts : add_part(t.parts, 'text', e.text || ''),
            error: e.is_error ? 'Claude stopped with an error' : t.error
        };
    }
    if (e.type === 'error') return { ...t, error: e.message };
    return t;
}

const strings = v => (Array.isArray(v) ? v.filter(x => typeof x === 'string') : []);

/**
 * A stored reply's parts: its `parts` when it has them; one kept before there were parts
 * (just `tools` and `text`) shows its steps, then its text.
 * @returns {Part[]}
 */
function stored_parts(t) {
    if (Array.isArray(t.parts)) {
        return t.parts
            .filter(p => p && (p.kind === 'text' || p.kind === 'step') && typeof p.text === 'string' && p.text)
            .map(p => ({ kind: p.kind, text: p.text }));
    }
    /** @type {Part[]} */
    let parts = [];
    for (const x of strings(t.tools)) parts = add_part(parts, 'step', x);
    return typeof t.text === 'string' ? add_part(parts, 'text', t.text) : parts;
}

/**
 * A conversation the bridge kept (GET /conversations/<id>) as the chat's turns, all done.
 * Anything malformed in it is dropped rather than shown.
 * @returns {Turn[]}
 */
export function conversation_turns(conv) {
    const turns = Array.isArray(conv?.turns) ? conv.turns : [];
    return turns
        .filter(t => t && (t.role === 'you' || t.role === 'claude'))
        .map(t => ({
            role: t.role,
            text: typeof t.text === 'string' ? t.text : '',
            parts: t.role === 'claude' ? stored_parts(t) : [],
            drafts: Array.isArray(t.drafts)
                ? t.drafts
                      .filter(d => d && typeof d.title === 'string' && typeof d.body === 'string')
                      .map(d => ({
                          repo: typeof d.repo === 'string' ? d.repo : null,
                          title: d.title,
                          body: d.body,
                          labels: strings(d.labels)
                      }))
                : [],
            ...(typeof t.error === 'string' && t.error ? { error: t.error } : {}),
            done: true
        }));
}

/**
 * The next turn from the messages queued while Claude worked: as many as fit in one prompt,
 * oldest first, joined by a blank line (like Claude Code sends what was typed meanwhile), and
 * the rest still queued. The first always goes, even alone over the limit (the bridge says so).
 * @param {string[]} queue
 * @returns {{ prompt: string, rest: string[] }}
 */
export function take_queued(queue, max = MAX_PROMPT) {
    if (!queue.length) return { prompt: '', rest: [] };
    let prompt = queue[0];
    let n = 1;
    while (n < queue.length && prompt.length + 2 + queue[n].length <= max) {
        prompt = `${prompt}\n\n${queue[n]}`;
        n++;
    }
    return { prompt, rest: queue.slice(n) };
}

/** The queue with one message taken out (the owner removed it before it was sent). */
export function unqueue(queue, index) {
    return queue.filter((_, i) => i !== index);
}

/**
 * The message box's height for its text: it grows with it from `min` lines to `max`, then
 * scrolls. `scroll_h` is the box's scrollHeight measured at height auto (padding included).
 * @returns {{ height: number, scroll: boolean }}
 */
export function composer_height(scroll_h, line_h, padding, min = 2, max = 10) {
    const low = line_h * min + padding;
    const high = line_h * max + padding;
    const h = Number.isFinite(scroll_h) ? scroll_h : 0;
    return { height: Math.ceil(Math.min(Math.max(h, low), high)), scroll: h > high + 1 };
}

/**
 * The bridge's conversation list (GET /conversations) checked: each with an id, a title, its
 * dates and message count; newest activity first, as the bridge sends it.
 * @returns {{ id: string, title: string, updated_at: string, messages: number }[]}
 */
export function parse_conversation_list(body) {
    const list = Array.isArray(body?.conversations) ? body.conversations : [];
    return list
        .filter(c => c && typeof c.id === 'string' && typeof c.updated_at === 'string')
        .map(c => ({
            id: c.id,
            title: typeof c.title === 'string' && c.title ? c.title : 'Untitled',
            updated_at: c.updated_at,
            messages: Number.isFinite(c.messages) ? c.messages : 0
        }));
}

const DAY = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });
const TIME = new Intl.DateTimeFormat('en-US', { hour: '2-digit', minute: '2-digit', hour12: false });

/**
 * When a conversation was last used, short: 'just now', '5 min ago', '3 h ago', then the day
 * and time ('Nov 28, 14:05', in the browser's time zone).
 */
export function conversation_when(iso, now = Date.now(), zone) {
    const t = Date.parse(iso);
    if (!Number.isFinite(t)) return '';
    const ago = now - t;
    if (ago < 60_000) return 'just now';
    if (ago < 3_600_000) return `${Math.floor(ago / 60_000)} min ago`;
    if (ago < 86_400_000) return `${Math.floor(ago / 3_600_000)} h ago`;
    const day = zone ? new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: zone }) : DAY;
    const time = zone
        ? new Intl.DateTimeFormat('en-US', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: zone })
        : TIME;
    return `${day.format(t)}, ${time.format(t)}`;
}

/** How many of the owner's messages this browser remembers for ↑ / ↓. */
export const HISTORY_MAX = 200;

/**
 * The messages ↑ / ↓ step through, newest first, like the CLI's history: this conversation's,
 * then the older ones this browser remembers (`stored`, newest first), each once.
 * @param {string[]} mine this conversation's messages, oldest first
 * @param {string[]} stored
 * @returns {string[]}
 */
export function history_list(mine, stored) {
    const out = [];
    const seen = new Set();
    for (const m of [...mine].reverse().concat(stored)) {
        if (typeof m !== 'string' || !m.trim() || seen.has(m)) continue;
        seen.add(m);
        out.push(m);
    }
    return out;
}

/**
 * The remembered messages with one more sent: newest first, each once, `max` at most.
 * @param {string[]} stored
 * @returns {string[]}
 */
export function remember(stored, text, max = HISTORY_MAX) {
    const t = String(text || '').trim();
    const list = strings(stored);
    if (!t) return list.slice(0, max);
    return [t, ...list.filter(m => m !== t)].slice(0, max);
}

/**
 * One step of ↑ (`up`) or ↓ through the history: the index showing (-1: none, the box as the
 * owner left it) → the next index and the text for the box (null: leave the box alone). ↓
 * past the newest empties the box again.
 * @param {string[]} list
 * @returns {{ index: number, text: string | null }}
 */
export function recall_step(list, index, up) {
    if (up) {
        if (index + 1 >= list.length) return { index, text: null };
        return { index: index + 1, text: list[index + 1] };
    }
    if (index < 0) return { index, text: null };
    if (index === 0) return { index: -1, text: '' };
    return { index: index - 1, text: list[index - 1] };
}

/** The slash commands the box knows (#80), like Claude Code's. */
export const COMMANDS = [
    { name: '/new', hint: 'Start a new conversation' },
    { name: '/resume', hint: 'Pick a past conversation' },
    { name: '/clear', hint: 'Clear the view (the conversation goes on)' }
];

/**
 * The commands to list while the box holds `/` and the start of a command's name, nothing
 * else; none once it holds more (a message that starts with a path is just a message).
 * @returns {{ name: string, hint: string }[]}
 */
export function slash_matches(input) {
    const s = String(input || '');
    if (!/^\/[a-z]*$/i.test(s)) return [];
    return COMMANDS.filter(c => c.name.startsWith(s.toLowerCase()));
}

/** The command a message is (`/new`, `/resume`, `/clear`; spaces around it allowed), else null. */
export function slash_command(input) {
    const s = String(input || '').trim().toLowerCase();
    return COMMANDS.find(c => c.name === s)?.name ?? null;
}
