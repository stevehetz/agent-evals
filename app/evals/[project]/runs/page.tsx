import Link from 'next/link';
import { notFound } from 'next/navigation';
import { connection } from 'next/server';
import { Suspense } from 'react';
import { Outcome } from '@/components/outcome';
import { Term } from '@/components/term';
import { project as get_project, runs_page, type RunFilters } from '@/lib/data';
import { agent_color, duration, money, project_path, repo_url, when } from '@/lib/format';

const OUTCOMES = ['success', 'error', 'cancelled'];

type Props = PageProps<'/evals/[project]/runs'>;

function one(v: string | string[] | undefined): string {
    return (Array.isArray(v) ? v[0] : v) || '';
}

export default function RunsPage({ params, searchParams }: Props) {
    return (
        <>
            <p className="page-note">
                What each agent job was for and how it ended; open one for its trace.
            </p>
            <Suspense fallback={<p className="empty">Loading runs…</p>}>
                <Runs params={params} searchParams={searchParams} />
            </Suspense>
        </>
    );
}

async function Runs({ params, searchParams }: Props) {
    await connection();
    const { project: slug } = await params;
    const p = await get_project(slug);
    if (!p) notFound();
    const query = await searchParams;
    const agent = one(query.agent);
    const outcome = one(query.outcome);
    const pr_text = one(query.pr);
    const cursor = one(query.cursor) || null;
    const filters: RunFilters = {
        agent: p.agent_workflows.includes(agent) ? agent : undefined,
        outcome: OUTCOMES.includes(outcome) ? outcome : undefined,
        pr: /^\d+$/.test(pr_text) ? Number(pr_text) : undefined
    };
    const page = await runs_page(p.project, filters, cursor);
    const base = project_path(p.project, '/runs');
    const repo = repo_url(p.repo);

    const keep = new URLSearchParams();
    if (filters.agent) keep.set('agent', filters.agent);
    if (filters.outcome) keep.set('outcome', filters.outcome);
    if (filters.pr) keep.set('pr', String(filters.pr));
    const filtered = keep.size > 0;

    return (
        <>
            <form className="controls" action={base}>
                <select name="agent" defaultValue={filters.agent || ''} aria-label="Agent">
                    <option value="">All agents</option>
                    {p.agent_workflows.map(a => (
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
                {filtered && <Link href={base}>Clear</Link>}
                <span className="sub-inline">Every agent job, newest first. Times are UTC.</span>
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
                                    <th>
                                        <Term id="agent" />
                                    </th>
                                    <th>PR</th>
                                    <th>Issue</th>
                                    <th>
                                        <Term id="outcome" />
                                    </th>
                                    <th className="r">
                                        <Term id="turns" />
                                    </th>
                                    <th className="r">
                                        <Term id="cost" />
                                    </th>
                                    <th className="r">Duration</th>
                                </tr>
                            </thead>
                            <tbody>
                                {page.data.map(r => (
                                    <tr key={r.run_id}>
                                        <td className="num">
                                            <Link href={`${base}/${r.run_id}`}>{when(r.started_at)}</Link>
                                        </td>
                                        <td>
                                            <span
                                                className="swatch"
                                                style={{
                                                    background: agent_color(r.agent, p.agent_workflows)
                                                }}
                                            />
                                            {r.agent}
                                        </td>
                                        <td className="num">
                                            {r.pr ? <a href={`${repo}/pull/${r.pr}`}>#{r.pr}</a> : '–'}
                                        </td>
                                        <td className="num">
                                            {r.issue ? (
                                                <a href={`${repo}/issues/${r.issue}`}>#{r.issue}</a>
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
                    <span>{cursor ? <Link href={`${base}?${keep}`}>← Newest</Link> : null}</span>
                    <span>
                        {page.next_cursor ? (
                            <Link
                                href={`${base}?${new URLSearchParams([...keep, ['cursor', page.next_cursor]])}`}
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
