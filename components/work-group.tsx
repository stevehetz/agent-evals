'use client';

// One of Work's groups (#132): a <details> whose open/closed state is remembered in this
// browser (lib/work-groups.mjs). The server renders it at its default (`default_open`: Done
// closed and the others open, #144; Done open on one of its later pages, so a pager link lands
// on it open); the saved state is applied on mount, and since the state lives here, the 15 s
// refresh (router.refresh()) and Done's pager links (client navigations) keep it.
import { useEffect, useState, type ReactNode } from 'react';
import { GROUPS_KEY, group_open, parse_groups, save_group } from '@/lib/work-groups.mjs';

// Browser storage can be missing or refuse (private windows): every group then stays at its default
function load(): string | null {
    try {
        return window.localStorage.getItem(GROUPS_KEY);
    } catch {
        return null;
    }
}
function save(value: string) {
    try {
        window.localStorage.setItem(GROUPS_KEY, value);
    } catch {}
}

export function WorkGroup({
    group,
    default_open,
    summary,
    children
}: {
    group: string;
    default_open: boolean;
    summary: ReactNode;
    children: ReactNode;
}) {
    const [open, setOpen] = useState(default_open);
    // The default it mounted with: a later navigation (Newer back to Done's first page) doesn't
    // close it
    const [fallback] = useState(default_open);

    // After hydration (the server can't know), apply what this browser saved
    useEffect(() => {
        const frame = requestAnimationFrame(() =>
            setOpen(group_open(parse_groups(load()), group, fallback))
        );
        return () => cancelAnimationFrame(frame);
    }, [group, fallback]);

    return (
        <details
            id={group === 'done' ? 'done' : undefined}
            className="card work-group"
            open={open}
            onToggle={e => {
                const now = e.currentTarget.open;
                if (now === open) return;
                setOpen(now);
                save(save_group(load(), group, now));
            }}
        >
            <summary>{summary}</summary>
            {children}
        </details>
    );
}
