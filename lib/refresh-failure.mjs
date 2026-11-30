// What Work does when a refresh fails (#154): retry the read once, keep the boards already on
// screen, and say so in the "Updated" line. Pure; components/keep-boards.tsx holds the state.

/** How long to wait before the one retry of a failed read: a deploy's gap is a few seconds. */
export const RETRY_MS = 1000;

/**
 * Runs `read`, and once more after `wait_ms` if it throws; the second error is thrown.
 * @template T
 * @param {() => Promise<T>} read
 * @param {{ wait_ms?: number, sleep?: (ms: number) => Promise<void> }} [opts]
 * @returns {Promise<T>}
 */
export async function retry_once(read, { wait_ms = RETRY_MS, sleep = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
    try {
        return await read();
    } catch {
        await sleep(wait_ms);
        return read();
    }
}

/**
 * What to show for a render: this render's content when it read fine, the last good content
 * when this one failed and there is one, else the error card.
 * @param {{ failed: boolean, has_kept: boolean }} at
 * @returns {'content' | 'kept' | 'card'}
 */
export function what_to_show({ failed, has_kept }) {
    if (!failed) return 'content';
    return has_kept ? 'kept' : 'card';
}

/** The service a `boards_error_kind` names. */
export function service_of(kind) {
    return kind === 'invokedb' ? 'InvokeDB' : 'GitHub';
}

/**
 * The note in the "Updated" line while the boards on screen are kept after a failed refresh:
 * "Couldn't read InvokeDB at 21:02, showing the copy from 21:01; retrying".
 * @param {{ failed_at: number, fetched_at: number, kind: string }} failure
 * @param {{ time_zone?: string }} [opts] the browser's own zone unless given (tests)
 */
export function refresh_note({ failed_at, fetched_at, kind }, { time_zone } = {}) {
    const fmt = new Intl.DateTimeFormat('en-GB', {
        hour: '2-digit',
        minute: '2-digit',
        timeZone: time_zone
    });
    const at = t => (Number.isFinite(t) && t > 0 ? fmt.format(t) : null);
    const failed = at(failed_at);
    const copy = at(fetched_at);
    return (
        `Couldn’t read ${service_of(kind)}${failed ? ` at ${failed}` : ''}, showing the copy` +
        `${copy ? ` from ${copy}` : ' already here'}; retrying`
    );
}
