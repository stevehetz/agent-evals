'use client';

// The agent's chat (#44, #63), shown in the Agent panel on Work. Talks to the bridge on the
// owner's Mac mini straight from the browser (bridge/README.md): GET /health to see whether
// it's reachable, POST /plan for each turn, streamed as server-sent events. There's no repo to
// pick: Claude works out which of the bridge's repos the owner means, and each draft names
// its own. Draft issues come back as cards; filing them is #45.
import { useEffect, useRef, useState } from 'react';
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
    const [sessionId, setSessionId] = useState<string | null>(null);
    const [running, setRunning] = useState(false);
    const abort = useRef<AbortController | null>(null);
    const list = useRef<HTMLOListElement | null>(null);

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
    }, [turns]);

    // Changes the last turn, Claude's reply; a no-op when there's none (after New conversation)
    const update = (fn: (t: Turn) => Turn) =>
        setTurns(all => {
            const last = all[all.length - 1];
            return last?.role === 'claude' ? [...all.slice(0, -1), fn(last)] : all;
        });

    async function send() {
        const text = prompt.trim();
        if (!text || running) return;
        setPrompt('');
        setRunning(true);
        setTurns(all => [
            ...all,
            { role: 'you', text, tools: [], drafts: [], done: true },
            { role: 'claude', text: '', tools: [], drafts: [], done: false }
        ]);
        const c = new AbortController();
        abort.current = c;
        try {
            const res = await fetch(`${bridge}/plan`, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ prompt: text, session_id: sessionId }),
                signal: c.signal
            });
            if (!res.ok || !res.body) {
                const why = await res.json().catch(() => ({}));
                throw new Error(why.error || `the bridge answered ${res.status}`);
            }
            const parser = sse_parser();
            const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
            for (;;) {
                const { value, done } = await reader.read();
                if (done || c.signal.aborted) break;
                for (const e of parser.feed(value)) {
                    // Nothing from a turn that was stopped or reset
                    if (c.signal.aborted) break;
                    if (e.type === 'session') setSessionId(e.session_id);
                    else if (e.type === 'text') update(t => ({ ...t, text: t.text + e.delta }));
                    else if (e.type === 'tool') update(t => ({ ...t, tools: [...t.tools, `${e.name} ${e.detail}`.trim()] }));
                    else if (e.type === 'denied') update(t => ({ ...t, tools: [...t.tools, `${e.name}: not allowed`] }));
                    else if (e.type === 'drafts') update(t => ({ ...t, drafts: e.drafts }));
                    else if (e.type === 'result') {
                        if (e.session_id) setSessionId(e.session_id);
                        update(t => ({ ...t, text: e.text || t.text, error: e.is_error ? 'Claude stopped with an error' : t.error }));
                    } else if (e.type === 'error') update(t => ({ ...t, error: e.message }));
                }
            }
        } catch (err) {
            // fetch and stream reads reject with a TypeError when the network drops
            const message = c.signal.aborted
                ? 'Stopped.'
                : err instanceof TypeError
                  ? LOST
                  : err instanceof Error
                    ? err.message
                    : String(err);
            update(t => ({ ...t, error: message }));
        } finally {
            update(t => ({ ...t, done: true }));
            setRunning(false);
            abort.current = null;
        }
    }

    function reset() {
        abort.current?.abort();
        setTurns([]);
        setSessionId(null);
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
                        value={prompt}
                        onChange={e => setPrompt(e.target.value)}
                        onKeyDown={e => {
                            // Enter sends; Shift+Enter is a new line
                            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                                e.preventDefault();
                                send();
                            }
                        }}
                        placeholder={turns.length ? 'Answer, or ask for changes' : 'Describe what you want done…'}
                        rows={2}
                        maxLength={8000}
                        disabled={running}
                        aria-label="Message"
                    />
                    {running ? (
                        <button
                            type="button"
                            className="agent-send"
                            aria-label="Stop"
                            onClick={() => abort.current?.abort()}
                        >
                            <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
                                <rect x="3" y="3" width="10" height="10" rx="2" fill="currentColor" />
                            </svg>
                        </button>
                    ) : (
                        <button type="submit" className="agent-send" aria-label="Send" disabled={!prompt.trim()}>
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
                    <button type="button" className="link-button" onClick={reset} disabled={!turns.length}>
                        New conversation
                    </button>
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
