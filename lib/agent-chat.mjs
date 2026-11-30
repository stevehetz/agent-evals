// Pure rules for the Agent panel's chat (#80): a reply built up from the bridge's events, a
// stored conversation as the chat's turns, the messages queued while Claude works, the
// conversation list, and how tall the message box is. The component (components/agent-chat.tsx)
// does the fetching and the DOM; this is tested in test/agent-chat.test.mjs.

/** The longest message the bridge takes (bridge/lib.mjs MAX_PROMPT). */
export const MAX_PROMPT = 8000;

/**
 * @typedef {{ repo: string | null, title: string, labels: string[], body: string }} Draft
 * @typedef {{ kind: 'text' | 'step', text: string }} Part
 * @typedef {{ media_type: string, data: string }} Image base64 data, no `data:` prefix
 * @typedef {{ role: 'you' | 'claude', text: string, tools: string[], parts?: Part[], drafts: Draft[], images?: Image[], image_count?: number, error?: string, done: boolean }} Turn
 * @typedef {{ text: string, images: Image[] }} Queued
 */

// Screenshots (#99): the bridge's limits (bridge/lib.mjs IMAGE_TYPES, MAX_IMAGES, MAX_IMAGE_BYTES)
export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
export const MAX_IMAGES = 4;
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

/** "1 screenshot" / "3 screenshots". */
export function screenshots(n) {
    return `${n} screenshot${n === 1 ? '' : 's'}`;
}

/**
 * Which of the files pasted or dropped can be attached to a message that already has `have`
 * images: images of the allowed types, MAX_IMAGE_BYTES or less, up to MAX_IMAGES in all.
 * `error` says why any were left out (null when none were).
 * @template {{ type: string, size: number, name?: string }} F
 * @param {number} have
 * @param {F[]} files
 * @returns {{ take: F[], error: string | null }}
 */
export function check_images(have, files) {
    const take = [];
    const why = [];
    let over = 0;
    for (const f of files) {
        const name = f.name ? `${f.name}` : 'That file';
        if (!IMAGE_TYPES.includes(f.type)) why.push(`${name} isn’t a PNG, JPEG, GIF or WebP image.`);
        else if (f.size > MAX_IMAGE_BYTES) why.push(`${name} is over ${MAX_IMAGE_BYTES / 1024 / 1024} MB.`);
        else if (have + take.length >= MAX_IMAGES) over++;
        else take.push(f);
    }
    if (over) why.push(`At most ${MAX_IMAGES} screenshots a message; ${over} left out.`);
    return { take, error: why.length ? why.join(' ') : null };
}

/**
 * A file read as a data URL (FileReader.readAsDataURL) as the image the bridge takes: its type
 * and the base64 after the prefix. Null for anything else.
 * @returns {Image | null}
 */
export function data_url_image(url) {
    const m = String(url || '').match(/^data:([a-z]+\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/]*={0,2})$/i);
    if (!m || !IMAGE_TYPES.includes(m[1].toLowerCase()) || !m[2]) return null;
    return { media_type: m[1].toLowerCase(), data: m[2] };
}

/** An image as a data URL again, for a thumbnail. */
export function image_src(img) {
    return `data:${img.media_type};base64,${img.data}`;
}

/** A reply's parts with a step added, or streamed text added to the text it follows. */
function add_part(parts, kind, text) {
    const last = parts[parts.length - 1];
    if (kind === 'text' && last?.kind === 'text') return [...parts.slice(0, -1), { kind, text: last.text + text }];
    return [...parts, { kind, text }];
}

/**
 * Claude's reply with one of the bridge's events applied (bridge/README.md, "API"); events
 * that don't change a reply (session, conversation) leave it as it was. `parts` keeps the
 * text and the steps in the order they streamed (#84), so the steps show between the text.
 * @param {Turn} t
 * @returns {Turn}
 */
export function apply_event(t, e) {
    const parts = t.parts || [];
    if (e.type === 'text') return { ...t, text: t.text + e.delta, parts: add_part(parts, 'text', e.delta) };
    if (e.type === 'tool' || e.type === 'denied') {
        const step = e.type === 'tool' ? `${e.name} ${e.detail ?? ''}`.trim() : `${e.name}: not allowed`;
        return { ...t, tools: [...t.tools, step], parts: add_part(parts, 'step', step) };
    }
    if (e.type === 'drafts') return { ...t, drafts: Array.isArray(e.drafts) ? e.drafts : [] };
    if (e.type === 'result') {
        // The result's text is the last message's; it's shown only if none streamed
        const streamed = parts.some(p => p.kind === 'text' && p.text.trim());
        return {
            ...t,
            text: e.text || t.text,
            parts: !streamed && e.text ? add_part(parts, 'text', e.text) : parts,
            error: e.is_error ? 'Claude stopped with an error' : t.error
        };
    }
    if (e.type === 'error') return { ...t, error: e.message };
    return t;
}

/**
 * What a reply shows, in order: its streamed parts, or for a stored turn (the bridge keeps
 * its steps and its text apart) the steps, then the text. `visible` turns a text into what's
 * shown (the draft block hidden); a text left empty is dropped.
 * @param {Turn} t
 * @param {(text: string) => string} visible
 * @returns {Part[]}
 */
export function turn_parts(t, visible = s => s) {
    const parts = t.parts?.length
        ? t.parts
        : [...t.tools.map(text => ({ kind: /** @type {const} */ ('step'), text })), { kind: /** @type {const} */ ('text'), text: t.text }];
    return parts.map(p => (p.kind === 'text' ? { ...p, text: visible(p.text) } : p)).filter(p => p.kind === 'step' || p.text.trim());
}

/** How many of the owner's earlier messages the browser keeps for ↑ / ↓ (#84). */
export const HISTORY_MAX = 100;

/** The browser's kept messages with one more sent: newest first, without repeats. */
export function remember(past, text, max = HISTORY_MAX) {
    const t = String(text || '').trim();
    if (!t) return past;
    return [t, ...past.filter(p => p !== t)].slice(0, max);
}

/**
 * The messages ↑ walks back through, newest first: this conversation's, then the older ones
 * the browser kept (`past`, newest first), each once.
 * @param {Turn[]} turns
 * @param {string[]} past
 * @returns {string[]}
 */
export function history_entries(turns, past) {
    const mine = turns.filter(t => t.role === 'you' && t.text.trim()).map(t => t.text.trim()).reverse();
    const out = [];
    for (const t of [...mine, ...past]) if (!out.includes(t)) out.push(t);
    return out;
}

/**
 * ↑ or ↓ in the message box, like the CLI's history: `index` is the entry showing (-1: none,
 * the owner's own text). ↑ starts only in an empty box, and both go on while the box still
 * holds the entry they put there; ↓ past the newest empties the box. Returns the new index
 * and the box's text, or null when the key is the box's own (moving the cursor).
 * @param {string[]} entries
 * @returns {{ index: number, text: string } | null}
 */
export function history_step(entries, index, key, box) {
    const browsing = index >= 0 && index < entries.length && box === entries[index];
    if (key === 'ArrowUp') {
        if (!browsing && box !== '') return null;
        const next = browsing ? index + 1 : 0;
        if (next >= entries.length) return browsing ? { index, text: box } : null;
        return { index: next, text: entries[next] };
    }
    if (key === 'ArrowDown') {
        if (!browsing) return null;
        return index === 0 ? { index: -1, text: '' } : { index: index - 1, text: entries[index - 1] };
    }
    return null;
}

/** The box's slash commands (#84), as the menu lists them. */
export const SLASH_COMMANDS = [
    { name: 'new', about: 'Start a new conversation' },
    { name: 'resume', about: 'Pick a past conversation' },
    { name: 'clear', about: 'Clear the view; the conversation goes on' }
];

/** The commands the menu lists for the box's text: those it starts, while it's `/` and a word. */
export function slash_menu(text) {
    const m = String(text || '').match(/^\/([a-z]*)$/i);
    if (!m) return [];
    const typed = m[1].toLowerCase();
    return SLASH_COMMANDS.filter(c => c.name.startsWith(typed));
}

/**
 * A message that is a slash command: `{ command }` for one of SLASH_COMMANDS, `{ unknown }`
 * for another `/word`, null for anything else (a message, even one starting with a path).
 * @returns {{ command: string } | { unknown: string } | null}
 */
export function parse_slash(text) {
    const m = String(text || '').trim().match(/^\/([a-z][\w-]*)$/i);
    if (!m) return null;
    const name = m[1].toLowerCase();
    return SLASH_COMMANDS.some(c => c.name === name) ? { command: name } : { unknown: name };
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
            // The bridge keeps how many screenshots a message had, not the images (#99)
            ...(t.role === 'you' && Number.isInteger(t.images) && t.images > 0 ? { image_count: t.images } : {}),
            done: true
        }));
}

/**
 * The next turn from the messages queued while Claude worked: as many as fit in one prompt,
 * oldest first, their texts joined by a blank line (like Claude Code sends what was typed
 * meanwhile) and their screenshots together, at most MAX_IMAGES (#99), and the rest still
 * queued. The first always goes, even alone over the limit (the bridge says so).
 * @param {Queued[]} queue
 * @returns {{ prompt: string, images: Image[], rest: Queued[] }}
 */
export function take_queued(queue, max = MAX_PROMPT, max_images = MAX_IMAGES) {
    if (!queue.length) return { prompt: '', images: [], rest: [] };
    let prompt = queue[0].text;
    let images = [...queue[0].images];
    let n = 1;
    while (n < queue.length) {
        const next = queue[n];
        const joined = !prompt ? next.text : !next.text ? prompt : `${prompt}\n\n${next.text}`;
        if (joined.length > max || images.length + next.images.length > max_images) break;
        prompt = joined;
        images = [...images, ...next.images];
        n++;
    }
    return { prompt, images, rest: queue.slice(n) };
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
