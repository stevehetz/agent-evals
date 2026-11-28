/** An outcome as a status dot plus its word (a status colour is never shown alone). */
export function Outcome({ value }: { value: string | null }) {
    const v = value || 'unknown';
    return <span className={`badge ${v}`}>{v}</span>;
}
