'use client';

// Work's boards, kept when a refresh fails (#154). Work re-renders every 15 s
// (components/live-refresh.tsx); when a render's read failed (InvokeDB restarting for a deploy,
// say), the server sends `failure` and no content, and this keeps the last good content on
// screen (its LiveRefresh stays mounted, so the 15 s refresh keeps retrying) with a note in the
// "Updated" line, gone on the next good refresh. With nothing kept yet, the error card shows.
import { createContext, useState, type ReactNode } from 'react';
import { what_to_show } from '@/lib/refresh-failure.mjs';

export interface RefreshFailure {
    /** When the failed read was made (the server's clock). */
    failed_at: number;
    /** `boards_error_kind`'s answer: which service failed. */
    kind: string;
}

/** The failed refresh behind the content on screen, if any: LiveRefresh shows its note. */
export const RefreshFailureContext = createContext<RefreshFailure | null>(null);

export function KeepBoards({
    failure,
    card,
    children
}: {
    failure: RefreshFailure | null;
    /** What shows when the read failed and nothing is kept yet. */
    card?: ReactNode;
    children?: ReactNode;
}) {
    const [kept, set_kept] = useState<ReactNode>(failure ? null : children);
    // A good render's content is kept (React's "information from previous renders" pattern)
    if (!failure && kept !== children) set_kept(children);
    const show = what_to_show({ failed: failure !== null, has_kept: kept != null });
    if (show === 'card') return card;
    return (
        <RefreshFailureContext.Provider value={failure}>
            {show === 'content' ? children : kept}
        </RefreshFailureContext.Provider>
    );
}
