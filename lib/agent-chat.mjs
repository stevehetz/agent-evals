// Pure rules for the Agent panel's chat (#80): a reply built up from the bridge's events, a
// stored conversation as the chat's turns, the messages queued while Claude works, the
// conversation list, and how tall the message box is. The component (components/agent-chat.tsx)
// does the fetching and the DOM; this is tested in test/agent-chat.test.mjs.

/** The longest message the bridge takes (bridge/lib.mjs MAX_PROMPT). */
export const MAX_PROMPT = 8000;

/**
 * @typedef {{ repo: string | null, title: string, labels: string[], body: string }} Draft
 * @typedef {{ role: 'you' | 'claude', text: string, tools: string[], drafts: Draft[], error?: string, done: boolean }} Turn
 */

/**
 * Claude's reply with one of the bridge's events applied (bridge/README.md, "API"); events
 * that don't change a reply (session, conversation) leave it as it was.
 * @param {Turn} t
 * @returns {Turn}
 */
export function apply_event(t, e) {
    if (e.type === 'text') return { ...t, text: t.text + e.delta };
    if (e.type === 'tool') return { ...t, tools: [...t.tools, `${e.name} ${e.detail}`.trim()] };
    if (e.type === 'denied') return { ...t, tools: [...t.tools, `${e.name}: not allowed`] };
    if (e.type === 'drafts') return { ...t, drafts: Array.isArray(e.drafts) ? e.drafts : [] };
    if (e.type === 'result') {
        return { ...t, text: e.text || t.text, error: e.is_error ? 'Claude stopped with an error' : t.error };
    }
    if (e.type === 'error') return { ...t, error: e.message };
    return t;
}

const strings = v => (Array.isArray(v) ? v.filter(x => typeof x === 'string') : []);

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
            tools: strings(t.tools),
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
