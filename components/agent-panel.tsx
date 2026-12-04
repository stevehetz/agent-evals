'use client';

// The Agent button and its floating panel on Work (#63): owner only (the page renders this only
// for the signed-in owner). The panel opens docked bottom-right, drags by its title bar and
// resizes from its corner; its place and size are remembered in this browser. Every page load
// starts closed, and the first open shows a new conversation (#177; past ones are in
// Conversations). Closing only hides it, so the conversation is still there when it's opened
// again without a reload (moving between pages included).
import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { AgentChat, type BridgeStatus } from '@/components/agent-chat';
import { clamp_box, default_box, parse_box } from '@/lib/agent-panel.mjs';

type Box = { x: number; y: number; w: number; h: number };
const BOX_KEY = 'agent-panel-box';
// Keys this browser no longer uses (#177): whether the panel was open, and which conversation
const STALE_KEYS = ['agent-panel-open', 'agent-conversation'];

/** The title bar's line under "Agent": where Claude runs, and whether the bridge answers. */
const STATUS_WORDS: Record<BridgeStatus, string> = {
    checking: 'Connecting to the Mac mini…',
    online: 'Claude on the Mac mini',
    offline: 'Mac mini unreachable',
    refused: 'Not allowed from this device'
};

// Browser storage can be missing or refuse (private windows): the panel works without it
function load(key: string): string | null {
    try {
        return window.localStorage.getItem(key);
    } catch {
        return null;
    }
}
function save(key: string, value: string) {
    try {
        window.localStorage.setItem(key, value);
    } catch {}
}

function viewport_box(b: Box | null): Box {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    return b ? clamp_box(b, vw, vh) : default_box(vw, vh);
}

export function AgentPanel({ bridge }: { bridge: string }) {
    const [open, setOpen] = useState(false);
    // The chat mounts on first open (so the bridge is only checked once it's wanted) and then
    // stays mounted while hidden, keeping the conversation
    const [started, setStarted] = useState(false);
    const [box, setBox] = useState<Box | null>(null);
    const [status, setStatus] = useState<BridgeStatus>('checking');
    const panel = useRef<HTMLDivElement | null>(null);

    const show = useCallback((value: boolean) => {
        setOpen(value);
        if (value) {
            setStarted(true);
            setBox(b => viewport_box(b ?? parse_box(load(BOX_KEY))));
        }
    }, []);

    // Clear what earlier versions remembered, so stale values don't hang around
    useEffect(() => {
        for (const key of STALE_KEYS) {
            try {
                window.localStorage.removeItem(key);
            } catch {}
        }
    }, []);

    // Keep it on screen when the window changes size
    useEffect(() => {
        const fit = () => setBox(b => (b ? viewport_box(b) : b));
        window.addEventListener('resize', fit);
        return () => window.removeEventListener('resize', fit);
    }, []);

    // Remember the size after a resize from the corner (CSS `resize`)
    useEffect(() => {
        const el = panel.current;
        if (!el || !open) return;
        const seen = new ResizeObserver(() => {
            setBox(b => {
                if (!b) return b;
                const w = Math.round(el.offsetWidth);
                const h = Math.round(el.offsetHeight);
                if (w === b.w && h === b.h) return b;
                const next = { ...b, w, h };
                save(BOX_KEY, JSON.stringify(next));
                return next;
            });
        });
        seen.observe(el);
        return () => seen.disconnect();
    }, [open]);

    // Drag by the title bar
    function drag(e: ReactPointerEvent<HTMLDivElement>) {
        if (e.button !== 0 || !box || (e.target as HTMLElement).closest('button')) return;
        e.preventDefault();
        const start = { px: e.clientX, py: e.clientY, x: box.x, y: box.y };
        const bar = e.currentTarget;
        bar.setPointerCapture(e.pointerId);
        let last = box;
        const move = (m: PointerEvent) => {
            last = viewport_box({ ...last, x: start.x + m.clientX - start.px, y: start.y + m.clientY - start.py });
            setBox(last);
        };
        const up = () => {
            bar.removeEventListener('pointermove', move);
            bar.removeEventListener('pointerup', up);
            bar.removeEventListener('pointercancel', up);
            save(BOX_KEY, JSON.stringify(last));
        };
        bar.addEventListener('pointermove', move);
        bar.addEventListener('pointerup', up);
        bar.addEventListener('pointercancel', up);
    }

    return (
        <>
            <button
                type="button"
                className="agent-button"
                aria-expanded={open}
                aria-controls="agent-panel"
                onClick={() => show(!open)}
            >
                <RobotIcon />
                Agent
            </button>
            {started && (
                <div
                    id="agent-panel"
                    ref={panel}
                    className="agent-panel"
                    role="dialog"
                    aria-label="Agent"
                    hidden={!open}
                    style={box ? { left: box.x, top: box.y, width: box.w, height: box.h } : undefined}
                >
                    <div className="agent-bar" onPointerDown={drag}>
                        <span className="agent-badge">
                            <RobotIcon />
                        </span>
                        <span className="agent-heading">
                            <span className="agent-title">Agent</span>
                            <span className="agent-sub">
                                <span className={`agent-dot ${status}`} aria-hidden="true" />
                                {STATUS_WORDS[status]}
                            </span>
                        </span>
                        <button type="button" className="agent-close" aria-label="Close" onClick={() => show(false)}>
                            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
                                <path
                                    d="M4 4l8 8M12 4l-8 8"
                                    stroke="currentColor"
                                    strokeWidth="1.7"
                                    strokeLinecap="round"
                                />
                            </svg>
                        </button>
                    </div>
                    <div className="agent-body">
                        <AgentChat bridge={bridge} onStatus={setStatus} />
                    </div>
                </div>
            )}
        </>
    );
}

function RobotIcon() {
    return (
        <svg className="agent-icon" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
            <g fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <rect x="4" y="8" width="16" height="12" rx="3" />
                <path d="M12 8V4.5" />
                <circle cx="12" cy="3.5" r="1" />
                <path d="M2 13v3M22 13v3" />
            </g>
            <g fill="currentColor">
                <circle cx="9" cy="13.5" r="1.4" />
                <circle cx="15" cy="13.5" r="1.4" />
                <rect x="9" y="16.6" width="6" height="1.4" rx="0.7" />
            </g>
        </svg>
    );
}
