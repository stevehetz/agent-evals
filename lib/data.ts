// Server-only reads from InvokeDB. The API key stays on the server: `server-only` makes any
// import of this file from a client component a build error.
import 'server-only';
import { cacheLife } from 'next/cache';
import { InvokeDB } from './invokedb.mjs';
import { TABLE } from './schema.mjs';

export interface Run {
    _id: string;
    run_id: string;
    source: string;
    agent: string;
    issue: number | null;
    pr: number | null;
    model: string | null;
    started_at: string;
    ended_at: string | null;
    duration_ms: number | null;
    num_turns: number | null;
    cost_usd: number | null;
    outcome: string;
    url: string;
}

export interface Span {
    _id: string;
    span_id: string;
    run_id: string;
    parent_span_id: string | null;
    name: string;
    kind: string;
    started_at: string;
    duration_ms: number | null;
    status: string | null;
    error: string | null;
}

export interface RunFilters {
    agent?: string;
    outcome?: string;
    pr?: number;
}

export const PAGE_SIZE = 50;

function db() {
    return new InvokeDB();
}

/** Every run, for the overview (a few hundred rows; cached for a few minutes). */
export async function all_runs(): Promise<Run[]> {
    'use cache';
    cacheLife('minutes');
    return (await db().query_all(TABLE.runs)) as Run[];
}

/** One page of runs, newest first. */
export async function runs_page(
    filters: RunFilters,
    cursor: string | null
): Promise<{ data: Run[]; next_cursor: string | null }> {
    'use cache';
    cacheLife('minutes');
    const where = [];
    if (filters.agent) where.push({ column: 'agent', op: 'eq', value: filters.agent });
    if (filters.outcome) where.push({ column: 'outcome', op: 'eq', value: filters.outcome });
    if (filters.pr) where.push({ column: 'pr', op: 'eq', value: filters.pr });
    return await db().call('POST', 'query', TABLE.runs, {
        filters: where,
        sort: [{ column: 'started_at', dir: 'desc' }],
        limit: PAGE_SIZE,
        cursor
    });
}

export async function run_with_spans(
    run_id: string
): Promise<{ run: Run | null; spans: Span[] }> {
    'use cache';
    cacheLife('minutes');
    const client = db();
    const [runs, spans] = await Promise.all([
        client.query_all(TABLE.runs, {
            filters: [{ column: 'run_id', op: 'eq', value: run_id }]
        }),
        client.query_all(TABLE.spans, {
            filters: [{ column: 'run_id', op: 'eq', value: run_id }]
        })
    ]);
    return { run: (runs[0] as Run) ?? null, spans: spans as Span[] };
}
