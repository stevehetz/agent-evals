import Link from 'next/link';
import { notFound } from 'next/navigation';
import { connection } from 'next/server';
import { Suspense } from 'react';
import { Outcome } from '@/components/outcome';
import { run_with_spans, type Span } from '@/lib/data';
import { REPO_URL, agent_color, duration, money, when } from '@/lib/format';
import { waterfall } from '@/lib/stats.mjs';

export default function RunPage({ params }: PageProps<'/runs/[id]'>) {
    return (
        <>
            <p className="sub">
                <Link href="/runs">← Runs</Link>
            </p>
            <Suspense fallback={<p className="empty">Loading the run…</p>}>
                <Run params={params} />
            </Suspense>
        </>
    );
}

async function Run({ params }: { params: PageProps<'/runs/[id]'>['params'] }) {
    await connection();
    const { id } = await params;
    if (!/^\d+-\d+$/.test(id)) notFound();
    const { run, spans } = await run_with_spans(id);
    if (!run) notFound();
    const w = waterfall(spans) as {
        job: Span | undefined;
        total_ms: number;
        rows: (Span & { offset: number; width: number; offset_ms: number })[];
    };

    return (
        <>
            <h1>
                <span className="swatch" style={{ background: agent_color(run.agent) }} />
                {run.agent}
                {run.pr ? ` · PR #${run.pr}` : ''}
            </h1>
            <p className="sub">
                {when(run.started_at)} UTC · <a href={run.url}>GitHub job log</a>
            </p>

            <section className="card">
                <dl className="facts">
                    <Fact label="Outcome">
                        <Outcome value={run.outcome} />
                    </Fact>
                    <Fact label="Cost">{money(run.cost_usd)}</Fact>
                    <Fact label="Turns">{run.num_turns ?? '–'}</Fact>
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
                <h2>Trace</h2>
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
                    Steps run one after another; the purple bar is Claude.
                </p>
            </section>
        </>
    );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
    return (
        <div>
            <dt>{label}</dt>
            <dd>{children}</dd>
        </div>
    );
}
