import Link from 'next/link';
import { connection } from 'next/server';
import { Suspense } from 'react';
import { Outcome } from '@/components/outcome';
import { runs_page, type RunFilters } from '@/lib/data';
import { REPO_URL, agent_color, duration, money, when } from '@/lib/format';
import { AGENTS } from '@/lib/stats.mjs';

const OUTCOMES = ['success', 'error', 'cancelled'];

type Params = Awaited<PageProps<'/runs'>['searchParams']>;

function one(v: string | string[] | undefined): string {
    return (Array.isArray(v) ? v[0] : v) || '';
}

export default function RunsPage({ searchParams }: PageProps<'/runs'>) {
    return (
        <>
            <h1>Runs</h1>
            <p className="sub">Every agent job, newest first. Times are UTC.</p>
            <Suspense fallback={<p className="empty">Loading runs…</p>}>
                <Runs searchParams={searchParams} />
            </Suspense>
        </>
    );
}

async function Runs({ searchParams }: { searchParams: PageProps<'/runs'>['searchParams'] }) {
    await connection();
    const params: Params = await searchParams;
    const agent = one(params.agent);
    const outcome = one(params.outcome);
    const pr_text = one(params.pr);
    const cursor = one(params.cursor) || null;
    const filters: RunFilters = {
        agent: AGENTS.includes(agent) ? agent : undefined,
        outcome: OUTCOMES.includes(outcome) ? outcome : undefined,
        pr: /^\d+$/.test(pr_text) ? Number(pr_text) : undefined
    };
    const page = await runs_page(filters, cursor);

    const keep = new URLSearchParams();
    if (filters.agent) keep.set('agent', filters.agent);
    if (filters.outcome) keep.set('outcome', filters.outcome);
    if (filters.pr) keep.set('pr', String(filters.pr));
    const filtered = keep.size > 0;

    return (
        <>
            <form className="controls" action="/runs">
                <select name="agent" defaultValue={filters.agent || ''} aria-label="Agent">
                    <option value="">All agents</option>
                    {AGENTS.map(a => (
                        <option key={a} value={a}>
                            {a}
                        </option>
                    ))}
                </select>
                <select name="outcome" defaultValue={filters.outcome || ''} aria-label="Outcome">
                    <option value="">All outcomes</option>
                    {OUTCOMES.map(o => (
                        <option key={o} value={o}>
                            {o}
                        </option>
                    ))}
                </select>
                <input
                    name="pr"
                    inputMode="numeric"
                    placeholder="PR #"
                    defaultValue={filters.pr || ''}
                    aria-label="Pull request number"
                />
                <button type="submit">Filter</button>
                {filtered && <Link href="/runs">Clear</Link>}
            </form>

            <section className="card">
                {page.data.length === 0 ? (
                    <p className="empty">No runs match.</p>
                ) : (
                    <div className="table-wrap">
                        <table>
                            <thead>
                                <tr>
                                    <th>Started</th>
                                    <th>Agent</th>
                                    <th>PR</th>
                                    <th>Issue</th>
                                    <th>Outcome</th>
                                    <th className="r">Turns</th>
                                    <th className="r">Cost</th>
                                    <th className="r">Duration</th>
                                </tr>
                            </thead>
                            <tbody>
                                {page.data.map(r => (
                                    <tr key={r.run_id}>
                                        <td className="num">
                                            <Link href={`/runs/${r.run_id}`}>{when(r.started_at)}</Link>
                                        </td>
                                        <td>
                                            <span
                                                className="swatch"
                                                style={{ background: agent_color(r.agent) }}
                                            />
                                            {r.agent}
                                        </td>
                                        <td className="num">
                                            {r.pr ? <a href={`${REPO_URL}/pull/${r.pr}`}>#{r.pr}</a> : '–'}
                                        </td>
                                        <td className="num">
                                            {r.issue ? (
                                                <a href={`${REPO_URL}/issues/${r.issue}`}>#{r.issue}</a>
                                            ) : (
                                                '–'
                                            )}
                                        </td>
                                        <td>
                                            <Outcome value={r.outcome} />
                                        </td>
                                        <td className="r num">{r.num_turns ?? '–'}</td>
                                        <td className="r num">{money(r.cost_usd)}</td>
                                        <td className="r num">{duration(r.duration_ms)}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
                <div className="pager">
                    <span>{cursor ? <Link href={`/runs?${keep}`}>← Newest</Link> : null}</span>
                    <span>
                        {page.next_cursor ? (
                            <Link
                                href={`/runs?${new URLSearchParams([...keep, ['cursor', page.next_cursor]])}`}
                            >
                                Older →
                            </Link>
                        ) : null}
                    </span>
                </div>
            </section>
        </>
    );
}
