import { parse_db_date } from './dates.mjs';

export function repo_url(repo: string): string {
    return `https://github.com/${repo}`;
}

const AGENT_SLOT: Record<string, number> = {
    implement: 1,
    review: 2,
    revise: 3,
    repair: 4,
    resolve: 5,
    'security-fix': 6,
    'deps-update': 7
};

/**
 * The CSS colour of an agent: a fixed categorical slot, so it never changes with filters. The
 * usual names keep their slots in every project; others take a slot by their place in the
 * project's `agent_workflows`.
 */
export function agent_color(agent: string, order: string[] = []): string {
    const slot = AGENT_SLOT[agent] ?? (order.indexOf(agent) >= 0 ? (order.indexOf(agent) % 8) + 1 : 8);
    return `var(--series-${slot})`;
}

export function project_path(project: string, rest = ''): string {
    return `/p/${encodeURIComponent(project)}${rest}`;
}

export function money(n: number | null | undefined, digits = 2): string {
    if (n === null || n === undefined || !Number.isFinite(n)) return '–';
    return `$${n.toFixed(digits)}`;
}

export function percent(n: number | null | undefined): string {
    if (n === null || n === undefined || !Number.isFinite(n)) return '–';
    return `${Math.round(n * 100)}%`;
}

export function duration(ms: number | null | undefined): string {
    if (ms === null || ms === undefined || !Number.isFinite(ms)) return '–';
    if (ms < 1000) return `${Math.round(ms)} ms`;
    const s = Math.round(ms / 1000);
    if (s < 60) return `${s} s`;
    const m = Math.floor(s / 60);
    if (m < 60) return `${m} min ${s % 60} s`;
    return `${Math.floor(m / 60)} h ${m % 60} min`;
}

/** A short duration for axes and tight cells: '45s', '12m', '1.5h', '2d'. */
export function short_duration(ms: number | null | undefined): string {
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

const DATE_TIME = new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'UTC'
});

/** 'Nov 28, 12:01' (UTC) from an InvokeDB date cell. */
export function when(value: string | null | undefined): string {
    const ms = parse_db_date(value);
    return Number.isFinite(ms) ? DATE_TIME.format(ms) : '–';
}

const DAY_LABEL = new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC'
});

/** 'Nov 28' from 'YYYY-MM-DD'. */
export function day_label(day: string): string {
    return DAY_LABEL.format(Date.parse(`${day}T00:00:00Z`));
}
