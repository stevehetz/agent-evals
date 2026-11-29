'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState, useTransition } from 'react';

/** How often Work reloads itself while the tab is visible (#52). */
const EVERY_MS = 60_000;

function ago(ms: number): string {
    const s = Math.max(0, Math.round(ms / 1000));
    if (s < 60) return `${s}s ago`;
    const m = Math.floor(s / 60);
    return m < 60 ? `${m} min ago` : `${Math.floor(m / 60)} h ago`;
}

/**
 * "Updated <n>s ago" for the boards read from GitHub, a Refresh button, and a refresh by
 * itself every 60 s while the tab is visible (#52). `fetched_at` is when the server read
 * GitHub (the read is cached 30 s, so a refresh may show the same read).
 */
export function LiveRefresh({ fetched_at }: { fetched_at: number }) {
    const router = useRouter();
    const [pending, start] = useTransition();
    const [now, set_now] = useState<number | null>(null);
    // Only a refresh the user asked for is announced; the ticking clock and the refresh
    // every 60 s stay quiet for screen readers
    const [asked, set_asked] = useState(false);

    useEffect(() => {
        const tick = () => set_now(Date.now());
        tick();
        const clock = setInterval(tick, 1000);
        return () => clearInterval(clock);
    }, []);

    useEffect(() => {
        let timer: ReturnType<typeof setInterval> | null = null;
        const refresh = () => start(() => router.refresh());
        const arm = () => {
            if (timer) clearInterval(timer);
            timer = null;
            if (document.visibilityState === 'visible') timer = setInterval(refresh, EVERY_MS);
        };
        const on_visible = () => {
            // Coming back to a tab that was hidden a while: catch up at once
            if (document.visibilityState === 'visible' && Date.now() - fetched_at >= EVERY_MS) {
                refresh();
            }
            arm();
        };
        arm();
        document.addEventListener('visibilitychange', on_visible);
        return () => {
            if (timer) clearInterval(timer);
            document.removeEventListener('visibilitychange', on_visible);
        };
    }, [router, fetched_at]);

    const iso = new Date(fetched_at).toISOString();
    const announce = !asked ? '' : pending ? 'Refreshing the boards…' : 'Boards refreshed';
    return (
        <p className="live-refresh muted">
            <span>
                Updated{' '}
                <time dateTime={iso}>{now === null ? 'just now' : ago(now - fetched_at)}</time>
            </span>
            <button
                type="button"
                className="link-button"
                onClick={() => {
                    set_asked(true);
                    start(() => router.refresh());
                }}
                disabled={pending}
            >
                {pending ? 'Refreshing…' : 'Refresh'}
            </button>
            <span className="sr-only" role="status">
                {announce}
            </span>
        </p>
    );
}
