import { STATUS_BADGES } from '@/lib/admin-health.mjs';

/** A health status (#79) as a badge: a dot in its status colour and always its word. */
export function StatusBadge({ status }: { status: keyof typeof STATUS_BADGES }) {
    const b = STATUS_BADGES[status];
    return (
        <span className={`label tone-${b.tone}`}>
            {b.tone !== 'muted' && <span className="dot" aria-hidden="true" />}
            {b.label}
        </span>
    );
}
