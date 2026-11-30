'use client';

import { useEffect, useState, useSyncExternalStore, useTransition } from 'react';
import { toggle_agent_label } from '@/app/work-actions';
import { PENDING_MS, shown_has } from '@/lib/label-toggle.mjs';

/**
 * The toggles GitHub accepted, by `repo#number`, shared by every toggle of the same issue (a
 * row shows its labels twice: under the title on a phone, in the Labels column when wide), so
 * the row shows the change at once, before the copy of the boards catches up.
 */
const toggled = new Map<string, { has: boolean; at: number }>();
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => {
    listeners.add(fn);
    return () => listeners.delete(fn);
};
const set_toggled = (key: string, value: { has: boolean; at: number } | null) => {
    if (value) toggled.set(key, value);
    else toggled.delete(key);
    for (const fn of listeners) fn();
};

/**
 * "+ agent" or "agent ×" on an open issue's row, for the signed-in owner only (#39): adds or
 * removes the `agent` label on GitHub through the Server Action, which checks the session and
 * the issue again. A failure says why on the row and changes nothing.
 */
export function AgentToggle({ repo, number, has }: { repo: string; number: number; has: boolean }) {
    const key = `${repo}#${number}`;
    const mine = useSyncExternalStore(
        subscribe,
        () => toggled.get(key),
        () => undefined
    );
    const [pending, start] = useTransition();
    const [error, set_error] = useState<string | null>(null);
    const [now, set_now] = useState(() => Date.now());

    // Once the copy agrees (or the toggle is old), the copy's labels are shown again
    useEffect(() => {
        if (!mine) return;
        if (mine.has === has) {
            set_toggled(key, null);
            return;
        }
        const left = mine.at + PENDING_MS - Date.now();
        const t = setTimeout(() => set_now(Date.now()), Math.max(0, left));
        return () => clearTimeout(t);
    }, [mine, has, key]);

    const on = shown_has(has, mine, Math.max(now, mine?.at ?? 0));
    const click = () => {
        set_error(null);
        start(async () => {
            const res = await toggle_agent_label(repo, number, !on);
            if (res.ok) set_toggled(key, { has: res.has, at: Date.now() });
            else set_error(res.error);
        });
    };
    return (
        <span className="agent-toggle">
            <button
                type="button"
                className={`label toggle${on ? ' on' : ''}`}
                onClick={click}
                disabled={pending}
                aria-pressed={on}
                title={on ? 'Remove the agent label: take it back from the agents' : 'Add the agent label: hand it to the agents'}
            >
                {pending ? '…' : on ? 'agent ×' : '+ agent'}
            </button>
            {error && (
                <span className="toggle-error" role="alert">
                    {error}
                </span>
            )}
        </span>
    );
}
