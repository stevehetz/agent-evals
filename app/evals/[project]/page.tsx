import Link from 'next/link';
import { notFound } from 'next/navigation';
import { connection } from 'next/server';
import { Suspense } from 'react';
import { BarChart, type Series } from '@/components/bar-chart';
import { Term } from '@/components/term';
import { all_runs, project as get_project } from '@/lib/data';
import {
    agent_color,
    day_label,
    duration,
    money,
    percent,
    project_path
} from '@/lib/format';
import { activity_window, overview, quiet_note } from '@/lib/stats.mjs';

const RANGES = [
    { days: 7, label: '7 days' },
    { days: 30, label: '30 days' },
    { days: 90, label: '90 days' },
    { days: 0, label: 'All' }
];

type Props = PageProps<'/evals/[project]'>;

export default function ProjectPage({ params, searchParams }: Props) {
    return (
        <>
            <p className="page-note">
                How much the agents run, what they cost and how often they succeed.
            </p>
            <Suspense fallback={<p className="empty">Loading runs…</p>}>
                <Overview params={params} searchParams={searchParams} />
            </Suspense>
        </>
    );
}

async function Overview({ params, searchParams }: Props) {
    await connection();
    const { project: slug } = await params;
    const p = await get_project(slug);
    if (!p) notFound();
    const query = await searchParams;
    const days = RANGES.some(r => String(r.days) === query.days) ? Number(query.days) : 30;
    const runs = await all_runs(p.project);
    // A quiet project shows the range up to its last run (#166)
    const w = activity_window(runs, { days });
    const note = quiet_note(w, days);
    const o = overview(runs, { days, now: w.end, order: p.agent_workflows });
    const color = (a: string) => agent_color(a, p.agent_workflows);
    const base = project_path(p.project);

    const series: Series[] = o.agents.map(a => ({ key: a, label: a, color: color(a) }));
    const run_days = o.per_day.map(d => ({ day: d.day, label: day_label(d.day), values: d.runs }));
    const cost_days = o.per_day.map(d => ({
        day: d.day,
        label: day_label(d.day),
        values: { cost: d.cost }
    }));

    return (
        <>
            {p.description && <p className="project-desc">{p.description}</p>}
            <div className="controls" aria-label="Time range">
                <div className="seg">
                    {RANGES.map(r => (
                        <Link
                            key={r.days}
                            href={r.days === 30 ? base : `${base}?days=${r.days}`}
                            aria-current={r.days === days ? 'true' : undefined}
                        >
                            {r.label}
                        </Link>
                    ))}
                </div>
                <span className="sub-inline">Every GitHub Actions job that ran Claude. Days are UTC.</span>
            </div>
            {note && <p className="live-note muted">{note}</p>}

            <div className="tiles">
                <Tile
                    label={<Term id="run">Agent runs</Term>}
                    value={o.totals.runs.toLocaleString('en-US')}
                />
                <Tile label={<Term id="cost" />} value={money(o.totals.cost, 0)} />
                <Tile label={<Term id="success_rate" />} value={percent(o.totals.success_rate)} />
                <Tile
                    label={
                        <>
                            <Term id="median">Median</Term> run
                        </>
                    }
                    value={duration(o.totals.median_duration_ms)}
                />
            </div>

            {o.totals.runs === 0 ? (
                <div className="card empty">
                    No runs in this range{runs.length === 0 ? ' yet: run the collector' : ''}.
                </div>
            ) : (
                <>
                    <div className="grid-2">
                        <section className="card">
                            <h2>Runs per day, by agent</h2>
                            <BarChart title="Runs per day, by agent" days={run_days} series={series} />
                        </section>
                        <section className="card">
                            <h2>Cost per day</h2>
                            <BarChart
                                title="Cost per day in US dollars"
                                days={cost_days}
                                series={[{ key: 'cost', label: 'Cost', color: 'var(--series-1)' }]}
                                unit="money"
                            />
                        </section>
                    </div>

                    <section className="card">
                        <h2>By agent</h2>
                        <div className="table-wrap">
                            <table>
                                <thead>
                                    <tr>
                                        <th>
                                            <Term id="agent" />
                                        </th>
                                        <th className="r">Runs</th>
                                        <th className="r">Success</th>
                                        <th className="r">Cost</th>
                                        <th className="r">Avg cost</th>
                                        <th className="r">
                                            Median <Term id="turns">turns</Term>
                                        </th>
                                        <th className="r">Median run</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {o.per_agent.map(a => (
                                        <tr key={a.agent}>
                                            <td>
                                                <span
                                                    className="swatch"
                                                    style={{ background: color(a.agent) }}
                                                />
                                                <Link href={`${base}/runs?agent=${a.agent}`}>
                                                    {a.agent}
                                                </Link>
                                            </td>
                                            <td className="r num">{a.runs}</td>
                                            <td className="r num">{percent(a.success_rate)}</td>
                                            <td className="r num">{money(a.cost)}</td>
                                            <td className="r num">{money(a.avg_cost)}</td>
                                            <td className="r num">{a.median_turns ?? '–'}</td>
                                            <td className="r num">{duration(a.median_duration_ms)}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </section>
                </>
            )}
        </>
    );
}

function Tile({ label, value }: { label: React.ReactNode; value: string }) {
    return (
        <div className="tile">
            <div className="tile-label">{label}</div>
            <div className="tile-value num">{value}</div>
        </div>
    );
}
