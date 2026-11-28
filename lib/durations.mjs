// Pure duration formatters: milliseconds to text for the pages ('1 h 5 min', '12m', '1.5h').

/**
 * A duration in words: '250 ms', '45 s', '3 min 5 s', '1 h 5 min'; '–' when missing.
 * @param {number | null | undefined} ms
 * @returns {string}
 */
export function duration(ms) {
    if (ms === null || ms === undefined || !Number.isFinite(ms)) return '–';
    if (ms < 1000) return `${Math.round(ms)} ms`;
    const s = Math.round(ms / 1000);
    if (s < 60) return `${s} s`;
    const m = Math.floor(s / 60);
    if (m < 60) return `${m} min ${s % 60} s`;
    return `${Math.floor(m / 60)} h ${m % 60} min`;
}

/**
 * A short duration for axes and tight cells: '45s', '12m', '1.5h', '2d'; '–' when missing.
 * @param {number | null | undefined} ms
 * @returns {string}
 */
export function short_duration(ms) {
    if (ms === null || ms === undefined || !Number.isFinite(ms)) return '–';
    const s = ms / 1000;
    if (s < 60) return `${Math.round(s)}s`;
    const m = s / 60;
    if (m < 60) return `${Math.round(m)}m`;
    const h = m / 60;
    if (h < 24) return `${h < 10 ? Math.round(h * 10) / 10 : Math.round(h)}h`;
    const d = h / 24;
    return `${d < 10 ? Math.round(d * 10) / 10 : Math.round(d)}d`;
}
