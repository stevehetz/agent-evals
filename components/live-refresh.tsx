'use client';

import { useRouter } from 'next/navigation';
import { useContext, useEffect, useState, useTransition } from 'react';
import { RefreshFailureContext } from '@/components/keep-boards';
import { refresh_note } from '@/lib/refresh-failure.mjs';

/** How often Work reloads itself while the tab is visible (#52; 15 s since #77, each reload being one InvokeDB read). */
const EVERY_MS = 15_000;

function ago(ms: number): string {
    const s = Math.max(0, Math.round(ms / 1000));
    if (s < 60) return `${s}s ago`;
    const m = Math.floor(s / 60);
    return m < 60 ? `${m} min ago` : `${Math.floor(m / 60)} h ago`;
}

/**
 * "Updated <n>s ago" for the boards read from GitHub, a Refresh button, and a refresh by
 * itself every 15 s while the tab is visible (#52, #77). `fetched_at` is when the copy was read from
 * GitHub (a reload may show the same copy until the refresh behind it lands). When a refresh
 * failed and the boards on screen were kept (#154, components/keep-boards.tsx), a note says so.
 */
export function LiveRefresh({ fetched_at }: { fetched_at: number }) {
    const router = useRouter();
    // Only a refresh the user asked for is announced; the ticking clock and the refresh
    // every 15 s stay quiet for screen readers. The asked-for refresh is its own
    // transition, and `last` says which kind ran last, so a timer refresh after a click
    // clears the message instead of announcing again
    const [pending, start] = useTransition();
    const [asking, start_asked] = useTransition();
    const [last, set_last] = useState<'asked' | 'timer' | null>(null);
    const [now, set_now] = useState<number | null>(null);
    // (#154) The last refresh failed and the boards on screen were kept: say so until a good one
    const failure = useContext(RefreshFailureContext);

    useEffect(() => {
        const tick = () => set_now(Date.now());
        tick();
        const clock = setInterval(tick, 1000);
        return () => clearInterval(clock);
    }, []);

    useEffect(() => {
        let timer: ReturnType<typeof setInterval> | null = null;
        const refresh = () => {
            set_last('timer');
            start(() => router.refresh());
        };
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
    const announce = asking
        ? 'Refreshing the boards…'
        : last === 'asked'
          ? 'Boards refreshed'
          : '';
    const busy = pending || asking;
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
                    set_last('asked');
                    start_asked(() => router.refresh());
                }}
                disabled={busy}
            >
                {busy ? 'Refreshing…' : 'Refresh'}
            </button>
            {failure && (
                <span className="refresh-failed">
                    {refresh_note({ ...failure, fetched_at })}
                </span>
            )}
            <span className="sr-only" role="status">
                {announce}
            </span>
        </p>
    );
}
