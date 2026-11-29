'use client';

// The agent's chat (#44, #63), shown in the Agent panel on Work. Talks to the bridge on the
// owner's Mac mini straight from the browser (bridge/README.md): GET /health to see whether
// it's reachable, POST /plan for each turn, streamed as server-sent events. There's no repo to
// pick: Claude works out which of the bridge's repos the owner means, and each draft names
// its own. Draft issues come back as cards; filing them is #45.
//
// Conversations (#80) are kept by the bridge, beside the Claude sessions they resume (GET
// /conversations, GET /conversations/<id>); this browser only remembers which one is open, so a
// reload brings it back. A message sent while Claude works waits as pending and goes as the
// next turn (lib/agent-chat.mjs).
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
    apply_event,
    composer_height,
    conversation_turns,
    conversation_when,
    parse_conversation_list,
    take_queued,
    unqueue
} from '@/lib/agent-chat.mjs';
import { sse_parser, visible_text } from '@/lib/plan-stream.mjs';

interface Draft {
    repo: string | null;
    title: string;
    labels: string[];
    body: string;
}

interface Turn {
    role: 'you' | 'claude';
    text: string;
    tools: string[];
    drafts: Draft[];
    error?: string;
    done: boolean;
}

interface Listed {
    id: string;
    title: string;
    updated_at: string;
    messages: number;
}

/** Which conversation is open, in this browser, so a reload brings it back. */
const OPEN_KEY = 'agent-conversation';
function load_open(): string | null {
    try {
        return window.localStorage.getItem(OPEN_KEY);
    } catch {
        return null;
    }
}
function save_open(id: string | null) {
    try {
        if (id) window.localStorage.setItem(OPEN_KEY, id);
        else window.localStorage.removeItem(OPEN_KEY);
    } catch {}
}

// offline: no answer (this device isn't on Tailscale, or the Mac mini or the bridge is down);
// refused: the bridge answered but turned this device away (another Tailscale user)
export type BridgeStatus = 'checking' | 'online' | 'offline' | 'refused';

/** A network failure in plain words, not the browser's "Failed to fetch" / "Load failed". */
const LOST = 'Lost the connection to the bridge. Check that this device is on Tailscale and the Mac mini is awake, then try again.';

export function AgentChat({ bridge, onStatus }: { bridge: string; onStatus?: (s: BridgeStatus) => void }) {
    const [status, setStatus] = useState<BridgeStatus>('checking');
    const [why, setWhy] = useState('');
    const [attempt, setAttempt] = useState(0);
    const [prompt, setPrompt] = useState('');
    const [turns, setTurns] = useState<Turn[]>([]);
    // The bridge's id for the open conversation; null until a new one's first turn starts
    const [conversationId, setConversationId] = useState<string | null>(null);
    const [running, setRunning] = useState(false);
    // Messages sent while Claude works, oldest first: the next turn
    const [queue, setQueue] = useState<string[]>([]);
    // The past conversations, when the list is showing
    const [listing, setListing] = useState<Listed[] | null>(null);
    const [listError, setListError] = useState('');
    const [loading, setLoading] = useState(false);
    const abort = useRef<AbortController | null>(null);
    // Bumped whenever another conversation is shown, so a turn still finishing changes nothing
    const generation = useRef(0);
    const list = useRef<HTMLOListElement | null>(null);
    const box = useRef<HTMLTextAreaElement | null>(null);
    const restored = useRef(false);

    useEffect(() => {
        const c = new AbortController();
        // A first Tailscale connection from another device can take a few seconds
        const timer = setTimeout(() => c.abort(), 8000);
        fetch(`${bridge}/health`, { signal: c.signal })
            .then(async r => {
                if (r.status === 403) {
                    const body = await r.json().catch(() => ({}));
                    setWhy(body.error || '');
                    return setStatus('refused');
                }
                const health = r.ok ? await r.json() : null;
                setStatus(health?.ok ? 'online' : 'offline');
            })
            .catch(() => setStatus('offline'))
            .finally(() => clearTimeout(timer));
        return () => c.abort();
    }, [bridge, attempt]);

    // The panel's title bar shows it
    useEffect(() => onStatus?.(status), [status, onStatus]);

    // Keep the newest message in view as it streams
    useEffect(() => {
        const el = list.current;
        if (el) el.scrollTop = el.scrollHeight;
    }, [turns, queue, listing]);

    // The message box grows with its text, from 2 lines to 10, then scrolls
    useLayoutEffect(() => {
        const el = box.current;
        if (!el) return;
        const css = getComputedStyle(el);
        const line = parseFloat(css.lineHeight) || 20;
        const padding = (parseFloat(css.paddingTop) || 0) + (parseFloat(css.paddingBottom) || 0);
        el.style.height = 'auto';
        const { height, scroll } = composer_height(el.scrollHeight, line, padding);
        el.style.height = `${height}px`;
        el.style.overflowY = scroll ? 'auto' : 'hidden';
    }, [prompt, status, listing]);

    // The queue and the open conversation are read when a turn ends, so they're kept in refs too
    const queued = useRef<string[]>([]);
    const setQueued = (next: string[]) => {
        queued.current = next;
        setQueue(next);
    };
    const conversation = useRef<string | null>(null);
    const setConversation = useCallback((id: string | null) => {
        conversation.current = id;
        setConversationId(id);
        save_open(id);
    }, []);

    // Shows a stored conversation (null: a new one), leaving whatever was showing: a turn still
    // running is stopped and the queue dropped
    const show = useCallback(
        (id: string | null, shown: Turn[]) => {
            generation.current++;
            abort.current?.abort();
            abort.current = null;
            setRunning(false);
            queued.current = [];
            setQueue([]);
            setTurns(shown);
            setConversation(id);
        },
        [setConversation]
    );

    const fetch_conversation = useCallback(
        async (id: string): Promise<Turn[] | null> => {
            const r = await fetch(`${bridge}/conversations/${encodeURIComponent(id)}`);
            if (r.status === 404) return null;
            if (!r.ok) throw new Error(`the bridge answered ${r.status}`);
            return conversation_turns(await r.json()) as Turn[];
        },
        [bridge]
    );

    // After a reload, the conversation that was open comes back
    useEffect(() => {
        if (status !== 'online' || restored.current) return;
        restored.current = true;
        const id = load_open();
        if (!id) return;
        const mine = generation.current;
        fetch_conversation(id)
            .then(shown => {
                // Not if the owner has started something meanwhile
                if (generation.current !== mine || abort.current || conversation.current) return;
                if (shown) show(id, shown);
                else save_open(null);
            })
            .catch(() => {});
    }, [status, fetch_conversation, show]);

    // Changes the last turn, Claude's reply, unless another conversation is showing by now
    const update = (mine: number, fn: (t: Turn) => Turn) => {
        if (generation.current !== mine) return;
        setTurns(all => {
            const last = all[all.length - 1];
            return last?.role === 'claude' ? [...all.slice(0, -1), fn(last)] : all;
        });
    };

    /** POST /plan; a bridge still finishing a stopped turn says busy (429) for a moment. */
    async function post_plan(text: string, signal: AbortSignal): Promise<Response> {
        for (let tries = 0; ; tries++) {
            const res = await fetch(`${bridge}/plan`, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ prompt: text, conversation_id: conversation.current }),
                signal
            });
            if (res.status !== 429 || tries >= 7) return res;
            await new Promise(ok => setTimeout(ok, 1000));
            if (signal.aborted) return res;
        }
    }

    async function run(text: string) {
        const mine = generation.current;
        setRunning(true);
        setTurns(all => [
            ...all,
            { role: 'you', text, tools: [], drafts: [], done: true },
            { role: 'claude', text: '', tools: [], drafts: [], done: false }
        ]);
        const c = new AbortController();
        abort.current = c;
        let lost = false;
        try {
            const res = await post_plan(text, c.signal);
            if (!res.ok || !res.body) {
                // The bridge no longer has this conversation: the next message starts a new one
                if (res.status === 404 && generation.current === mine) setConversation(null);
                const why = await res.json().catch(() => ({}));
                throw new Error(why.error || `the bridge answered ${res.status}`);
            }
            const parser = sse_parser();
            const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
            for (;;) {
                const { value, done } = await reader.read();
                if (done || c.signal.aborted) break;
                for (const e of parser.feed(value)) {
                    // Nothing from a turn that was stopped or left
                    if (c.signal.aborted || generation.current !== mine) break;
                    if (e.type === 'conversation' && typeof e.id === 'string') setConversation(e.id);
                    else update(mine, t => apply_event(t, e) as Turn);
                }
            }
        } catch (err) {
            // fetch and stream reads reject with a TypeError when the network drops
            lost = !c.signal.aborted && err instanceof TypeError;
            const message = c.signal.aborted
                ? 'Stopped.'
                : lost
                  ? LOST
                  : err instanceof Error
                    ? err.message
                    : String(err);
            update(mine, t => ({ ...t, error: message }));
        } finally {
            update(mine, t => ({ ...t, done: true }));
            if (generation.current === mine) {
                abort.current = null;
                setRunning(false);
                if (lost && queued.current.length) {
                    // The bridge is out of reach: what was queued goes back in the box, not lost
                    const back = queued.current.join('\n\n');
                    setQueued([]);
                    setPrompt(p => (p.trim() ? `${back}\n\n${p}` : back));
                } else if (queued.current.length) {
                    // What was sent meanwhile goes as the next turn
                    const next = take_queued(queued.current);
                    setQueued(next.rest);
                    void run(next.prompt);
                }
            }
        }
    }

    function send() {
        const text = prompt.trim();
        if (!text) return;
        setPrompt('');
        if (running) setQueued([...queued.current, text]);
        else void run(text);
    }

    async function open_list() {
        setListing([]);
        setListError('');
        setLoading(true);
        try {
            const r = await fetch(`${bridge}/conversations`);
            if (!r.ok) throw new Error(`the bridge answered ${r.status}`);
            setListing(parse_conversation_list(await r.json()));
        } catch (err) {
            setListError(err instanceof TypeError ? LOST : err instanceof Error ? err.message : String(err));
        } finally {
            setLoading(false);
        }
    }

    async function open_conversation(id: string) {
        if (id === conversation.current) return setListing(null);
        setListError('');
        setLoading(true);
        try {
            const shown = await fetch_conversation(id);
            if (!shown) throw new Error('That conversation is gone from the bridge.');
            show(id, shown);
            setListing(null);
        } catch (err) {
            setListError(err instanceof TypeError ? LOST : err instanceof Error ? err.message : String(err));
        } finally {
            setLoading(false);
        }
    }

    function reset() {
        show(null, []);
        setListing(null);
    }

    if (status === 'checking') return <p className="empty agent-note">Looking for the bridge…</p>;
    if (status === 'offline' || status === 'refused') {
        return (
            <div className="agent-note">
                {status === 'offline' ? (
                    <p>
                        <strong>Can’t reach the bridge from this device.</strong> The agent runs on the
                        Mac mini, so connect this device to Tailscale. If it already is, the Mac mini
                        may be asleep or the bridge stopped (<code>pm2 status console-bridge</code>).
                    </p>
                ) : (
                    <p>
                        <strong>The bridge turned this device away</strong>
                        {why ? ` (${why})` : ''}. Only the owner’s Tailscale account can use it.
                    </p>
                )}
                <p>
                    <button
                        type="button"
                        onClick={() => {
                            setStatus('checking');
                            setAttempt(a => a + 1);
                        }}
                    >
                        Try again
                    </button>
                </p>
                <p className="muted">Looking at {bridge}</p>
            </div>
        );
    }

    if (listing) {
        const now = Date.now();
        return (
            <div className="agent-chat">
                <div className="agent-list-head">
                    <button type="button" className="link-button" onClick={() => setListing(null)}>
                        ← Back
                    </button>
                    <span className="agent-list-title">Conversations</span>
                    <button type="button" className="link-button" onClick={reset}>
                        New conversation
                    </button>
                </div>
                <div className="agent-list">
                    {listError && <p className="plan-error">{listError}</p>}
                    {loading && !listing.length && <p className="empty">Loading…</p>}
                    {!loading && !listError && !listing.length && <p className="empty">No conversations yet.</p>}
                    <ul>
                        {listing.map(c => (
                            <li key={c.id}>
                                <button
                                    type="button"
                                    className={`agent-list-item${c.id === conversationId ? ' current' : ''}`}
                                    aria-current={c.id === conversationId ? 'true' : undefined}
                                    disabled={loading}
                                    onClick={() => open_conversation(c.id)}
                                >
                                    <span className="agent-list-name">{c.title}</span>
                                    <span className="agent-list-meta">
                                        {conversation_when(c.updated_at, now)} · {c.messages} message
                                        {c.messages === 1 ? '' : 's'}
                                    </span>
                                </button>
                            </li>
                        ))}
                    </ul>
                </div>
            </div>
        );
    }

    return (
        <div className="agent-chat">
            <ol className="plan-turns" ref={list}>
                {turns.length === 0 && (
                    <li className="agent-welcome">
                        <p className="agent-welcome-title">What should get done?</p>
                        <p className="agent-welcome-text">
                            Describe a change in any of your repos. Claude reads the code and the open issues, asks what
                            it needs, then drafts issues for the agents.
                        </p>
                    </li>
                )}
                {turns.map((t, i) => (
                    <li key={i} className={`plan-turn ${t.role}`}>
                        {t.role === 'claude' && <div className="plan-who">Claude</div>}
                        {t.tools.length > 0 && (
                            <details className="plan-tools">
                                <summary>
                                    {t.tools.length} step{t.tools.length === 1 ? '' : 's'}
                                    {!t.done ? '…' : ''}
                                </summary>
                                <ul>
                                    {t.tools.map((x, j) => (
                                        <li key={j}>{x}</li>
                                    ))}
                                </ul>
                            </details>
                        )}
                        {visible_text(t.text) ? (
                            <div className="plan-text">{visible_text(t.text)}</div>
                        ) : (
                            !t.done && (
                                <div className="plan-thinking" role="status" aria-label="Thinking">
                                    <span />
                                    <span />
                                    <span />
                                </div>
                            )
                        )}
                        {t.error && <p className="plan-error">{t.error}</p>}
                        {t.drafts.length > 0 && (
                            <div className="plan-drafts">
                                {t.drafts.map((d, j) => (
                                    <DraftCard key={j} draft={d} />
                                ))}
                            </div>
                        )}
                    </li>
                ))}
                {queue.map((q, i) => (
                    <li key={`q${i}`} className="plan-turn you pending">
                        <div className="plan-text">{q}</div>
                        <div className="plan-pending">
                            Sends when Claude finishes ·{' '}
                            <button type="button" className="link-button" onClick={() => setQueued(unqueue(queued.current, i))}>
                                Remove
                            </button>
                        </div>
                    </li>
                ))}
            </ol>

            <form
                className="agent-input"
                onSubmit={e => {
                    e.preventDefault();
                    send();
                }}
            >
                <div className="agent-composer">
                    <textarea
                        ref={box}
                        value={prompt}
                        onChange={e => setPrompt(e.target.value)}
                        onKeyDown={e => {
                            // Enter sends; Shift+Enter is a new line
                            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                                e.preventDefault();
                                send();
                            }
                        }}
                        placeholder={
                            running
                                ? 'Claude is working; what you send goes next'
                                : turns.length
                                  ? 'Answer, or ask for changes'
                                  : 'Describe what you want done…'
                        }
                        rows={2}
                        maxLength={8000}
                        aria-label="Message"
                    />
                    {running && (
                        <button
                            type="button"
                            className="agent-send"
                            aria-label="Stop"
                            title="Stop this turn"
                            onClick={() => abort.current?.abort()}
                        >
                            <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
                                <rect x="3" y="3" width="10" height="10" rx="2" fill="currentColor" />
                            </svg>
                        </button>
                    )}
                    {(!running || prompt.trim()) && (
                        <button
                            type="submit"
                            className="agent-send"
                            aria-label={running ? 'Send next' : 'Send'}
                            disabled={!prompt.trim()}
                        >
                            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
                                <path
                                    d="M8 13V3M3.5 7.5 8 3l4.5 4.5"
                                    fill="none"
                                    stroke="currentColor"
                                    strokeWidth="1.8"
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                />
                            </svg>
                        </button>
                    )}
                </div>
                <div className="agent-input-actions">
                    <span className="agent-links">
                        <button type="button" className="link-button" onClick={open_list}>
                            Conversations
                        </button>
                        <button type="button" className="link-button" onClick={reset} disabled={!turns.length}>
                            New conversation
                        </button>
                    </span>
                    <span className="agent-keys">
                        <kbd>Enter</kbd> to send · <kbd>Shift</kbd>+<kbd>Enter</kbd> new line
                    </span>
                </div>
            </form>
        </div>
    );
}

/** One draft issue, editable in place. Creating it on GitHub comes with #45. */
function DraftCard({ draft }: { draft: Draft }) {
    const [editing, setEditing] = useState(false);
    const [title, setTitle] = useState(draft.title);
    const [body, setBody] = useState(draft.body);
    return (
        <article className="card draft">
            <div className="draft-head">
                <span className="muted num">{draft.repo || 'repo not given'}</span>
                {draft.labels.map(l => (
                    <span key={l} className="label">
                        {l}
                    </span>
                ))}
                <button type="button" className="link-button" onClick={() => setEditing(!editing)}>
                    {editing ? 'Done' : 'Edit'}
                </button>
            </div>
            {editing ? (
                <>
                    <input
                        className="draft-title-input"
                        value={title}
                        onChange={e => setTitle(e.target.value)}
                        aria-label="Title"
                    />
                    <textarea
                        className="draft-body-input"
                        value={body}
                        onChange={e => setBody(e.target.value)}
                        rows={10}
                        aria-label="Body"
                    />
                </>
            ) : (
                <>
                    <h3 className="draft-title">{title}</h3>
                    <pre className="draft-body">{body}</pre>
                </>
            )}
        </article>
    );
}
