import Link from 'next/link';
import { notFound } from 'next/navigation';
import { connection } from 'next/server';
import { Suspense } from 'react';
import { Outcome } from '@/components/outcome';
import { Term } from '@/components/term';
import { project as get_project, run_with_spans, type Span } from '@/lib/data';
import { agent_color, duration, money, project_path, repo_url, when } from '@/lib/format';
import { waterfall } from '@/lib/stats.mjs';

type Props = PageProps<'/evals/[project]/runs/[id]'>;

export default function RunPage({ params }: Props) {
    return (
        <>
            <p className="page-note">
                What one agent run cost, how it ended and where its time went.
            </p>
            <Suspense fallback={<p className="empty">Loading the run…</p>}>
                <Run params={params} />
            </Suspense>
        </>
    );
}

async function Run({ params }: { params: Props['params'] }) {
    await connection();
    const { project: slug, id } = await params;
    if (!/^\d+-\d+$/.test(id)) notFound();
    const p = await get_project(slug);
    if (!p) notFound();
    const { run, spans } = await run_with_spans(p.project, id);
    if (!run) notFound();
    const REPO_URL = repo_url(p.repo);
    const w = waterfall(spans) as {
        job: Span | undefined;
        total_ms: number;
        rows: (Span & { offset: number; width: number; offset_ms: number })[];
    };

    return (
        <>
            <p className="sub">
                <Link href={project_path(p.project, '/runs')}>← All runs</Link>
            </p>
            <h1 className="page-title">
                <span
                    className="swatch"
                    style={{ background: agent_color(run.agent, p.agent_workflows) }}
                />
                {run.agent}
                {run.pr ? ` · PR #${run.pr}` : ''}
            </h1>
            <p className="sub">
                {when(run.started_at)} UTC · <a href={run.url}>GitHub job log</a>
            </p>

            <section className="card">
                <dl className="facts">
                    <Fact label={<Term id="outcome" />}>
                        <Outcome value={run.outcome} />
                    </Fact>
                    <Fact label={<Term id="cost" />}>{money(run.cost_usd)}</Fact>
                    <Fact label={<Term id="turns" />}>{run.num_turns ?? '–'}</Fact>
                    <Fact label="Duration">{duration(run.duration_ms)}</Fact>
                    <Fact label="Model">{run.model || '–'}</Fact>
                    <Fact label="Pull request">
                        {run.pr ? <a href={`${REPO_URL}/pull/${run.pr}`}>#{run.pr}</a> : '–'}
                    </Fact>
                    <Fact label="Issue">
                        {run.issue ? <a href={`${REPO_URL}/issues/${run.issue}`}>#{run.issue}</a> : '–'}
                    </Fact>
                </dl>
            </section>

            <section className="card">
                <h2>
                    <Term id="trace" />
                </h2>
                {w.rows.length === 0 ? (
                    <p className="empty">No spans recorded for this run.</p>
                ) : (
                    <div className="waterfall" role="table" aria-label="Steps of the job">
                        <div className="wf-row wf-head" role="row">
                            <span role="columnheader">{w.job?.name ?? 'Job'}</span>
                            <span role="columnheader" />
                            <span role="columnheader" className="wf-dur">
                                {duration(w.total_ms)}
                            </span>
                        </div>
                        {w.rows.map(s => {
                            const failed = s.status === 'failure' || Boolean(s.error);
                            const tip = [
                                s.name,
                                `starts at +${duration(s.offset_ms)}`,
                                `takes ${duration(s.duration_ms)}`,
                                s.kind === 'llm' ? 'Claude' : null,
                                s.error ? `error: ${s.error}` : null
                            ]
                                .filter(Boolean)
                                .join(' · ');
                            return (
                                <div className="wf-row" role="row" key={s.span_id} title={tip}>
                                    <span className="wf-name" role="cell">
                                        {s.kind === 'llm' ? <strong>{s.name}</strong> : s.name}
                                        {failed ? ' (failed)' : ''}
                                    </span>
                                    <span className="wf-track" role="cell">
                                        <span
                                            className={`wf-bar${s.kind === 'llm' ? ' llm' : ''}${failed ? ' failure' : ''}`}
                                            style={{
                                                left: `${s.offset * 100}%`,
                                                width: `${s.width * 100}%`
                                            }}
                                        />
                                    </span>
                                    <span className="wf-dur num" role="cell">
                                        {duration(s.duration_ms)}
                                    </span>
                                </div>
                            );
                        })}
                    </div>
                )}
                <p className="sub" style={{ marginTop: 12, marginBottom: 0 }}>
                    Each bar is a <Term id="span">span</Term>; steps run one after another, and
                    the purple bar is Claude.
                </p>
            </section>
        </>
    );
}

function Fact({ label, children }: { label: React.ReactNode; children: React.ReactNode }) {
    return (
        <div>
            <dt>{label}</dt>
            <dd>{children}</dd>
        </div>
    );
}
