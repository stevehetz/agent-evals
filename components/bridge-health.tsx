'use client';

// The Admin page's bridge check (#79): asks the bridge on the Mac mini for /health straight from
// the browser, as the Agent panel does (components/agent-chat.tsx): only the owner's devices on
// the tailnet reach it, so this server can't ask for them.
import { useEffect, useState } from 'react';
import { STATUS_BADGES } from '@/lib/admin-health.mjs';
import { StatusBadge } from '@/components/status-badge';

type State =
    | { kind: 'checking' }
    | { kind: 'ok'; busy: boolean; repos: string[] }
    | { kind: 'refused'; why: string }
    | { kind: 'down' };

export function BridgeHealth({ bridge }: { bridge: string }) {
    const [state, setState] = useState<State>({ kind: 'checking' });
    const [attempt, setAttempt] = useState(0);

    useEffect(() => {
        const c = new AbortController();
        // A first Tailscale connection from another device can take a few seconds
        const timer = setTimeout(() => c.abort(), 8000);
        fetch(`${bridge}/health`, { signal: c.signal })
            .then(async r => {
                const body = await r.json().catch(() => ({}));
                if (r.status === 403) return setState({ kind: 'refused', why: body.error || '' });
                if (r.ok && body?.ok) {
                    return setState({
                        kind: 'ok',
                        busy: !!body.busy,
                        repos: Array.isArray(body.repos) ? body.repos.map(String) : []
                    });
                }
                setState({ kind: 'down' });
            })
            .catch(() => setState({ kind: 'down' }))
            .finally(() => clearTimeout(timer));
        return () => {
            clearTimeout(timer);
            c.abort();
        };
    }, [bridge, attempt]);

    const status: keyof typeof STATUS_BADGES =
        state.kind === 'checking' ? 'checking' : state.kind === 'ok' ? 'ok' : 'down';
    return (
        <>
            <td>
                <StatusBadge status={status} />
            </td>
            <td>
                {state.kind === 'checking' && <span className="muted">Asking the bridge…</span>}
                {state.kind === 'ok' && (
                    <>
                        Answers{state.busy ? ', working on a request' : ', idle'}.{' '}
                        {state.repos.length > 0 && (
                            <span className="muted">Repos: {state.repos.join(', ')}.</span>
                        )}
                    </>
                )}
                {state.kind === 'refused' && (
                    <>Answers, but refused this browser{state.why ? `: ${state.why}` : ''}.</>
                )}
                {state.kind === 'down' && (
                    <>
                        No answer: the Mac mini is asleep, the bridge is stopped, or this device
                        isn’t on the tailnet.
                    </>
                )}{' '}
                {state.kind !== 'checking' && (
                    <button type="button" className="link-button" onClick={() => setAttempt(a => a + 1)}>
                        Check again
                    </button>
                )}
            </td>
        </>
    );
}
