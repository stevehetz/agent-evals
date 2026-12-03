import Link from 'next/link';
import { notFound } from 'next/navigation';
import { connection } from 'next/server';
import { Suspense } from 'react';
import { BarChart, type BarDay } from '@/components/bar-chart';
import { GapChart, MEDIAN_COLOR, P90_COLOR, type GapPoint } from '@/components/gap-chart';
import { Outcome } from '@/components/outcome';
import { Term } from '@/components/term';
import { GLOSSARY, type TermKey } from '@/lib/glossary';
import { all_runs, project as get_project, work_items, type WorkItem } from '@/lib/data';
import { activity_window, quiet_note } from '@/lib/stats.mjs';
import { escape_rate, REDECIDE_PER_RUN } from '@/lib/escapes.mjs';
import { day_label, percent, project_path, repo_url, short_duration, when } from '@/lib/format';
import { GAPS, time_to_signal } from '@/lib/time-to-signal.mjs';

const RANGES = [
    { days: 7, label: '7 days' },
    { days: 30, label: '30 days' },
    { days: 90, label: '90 days' },
    { days: 0, label: 'All' }
];

type Props = PageProps<'/evals/[project]/signal'>;

export default function SignalPage({ params, searchParams }: Props) {
    return (
        <>
            <p className="page-note">
                How long an agent&apos;s change takes from its issue to proven in production (
                <Term id="time_to_signal">time to signal</Term>), which step slows it, and how
                many merges needed fixing afterwards.
            </p>
            <Suspense fallback={<p className="empty">Loading work items…</p>}>
                <Signal params={params} searchParams={searchParams} />
            </Suspense>
        </>
    );
}

function change_text(ms: number | null | undefined): string {
    if (ms === null || ms === undefined) return '–';
    if (Math.abs(ms) < 1000) return 'same';
    return `${ms > 0 ? '+' : '−'}${short_duration(Math.abs(ms))}`;
}

async function Signal({ params, searchParams }: Props) {
    await connection();
    const { project: slug } = await params;
    const p = await get_project(slug);
    if (!p) notFound();
    const query = await searchParams;
    const days = RANGES.some(r => String(r.days) === query.days) ? Number(query.days) : 30;
    const base = project_path(p.project, '/signal');
    const repo = repo_url(p.repo);

    if (!p.agent_pr_label) {
        return (
            <div className="card empty">
                This project has no agent PR label, so it has no work items to time.
            </div>
        );
    }

    const [items, runs] = await Promise.all([work_items(p.project), all_runs(p.project)]);
    // A quiet project shows the range up to its last run (#166)
    const w = activity_window(runs, { days });
    const note = quiet_note(w, days);
    const t = time_to_signal(items, { days, now: w.end });
    const per = t.size === 'week' ? 'week' : 'day';
    const bucket_label = (start: string) =>
        t.size === 'week' ? `Week of ${day_label(start)}` : day_label(start);
    const grew = GAPS.find(g => g.key === t.growth.grew);

    return (
        <>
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
                <span className="sub-inline">
                    Each agent PR from the issue&apos;s <code>agent</code> label to E2E passing
                    after its deploy. Grouped by the {per} it was labelled, UTC.
                </span>
            </div>
            {note && <p className="live-note muted">{note}</p>}

            <div className="tiles">
                <Tile
                    label={<Term id="work_item">Work items</Term>}
                    value={`${t.finished} / ${t.items}`}
                    note="reached E2E"
                />
                <Tile
                    label={
                        <>
                            <Term id="median" />, labelled → E2E
                        </>
                    }
                    value={short_duration(t.overall.total.median)}
                />
                <Tile
                    label={
                        <>
                            <Term id="p90" />, labelled → E2E
                        </>
                    }
                    value={short_duration(t.overall.total.p90)}
                />
                <Tile
                    label="Grew most"
                    value={grew ? grew.label : '–'}
                    note={
                        grew
                            ? `${change_text(t.growth.changes[grew.key])} median vs ${bucket_label(t.growth.previous as string)}`
                            : t.growth.latest
                              ? 'no step grew'
                              : `needs two ${per}s with items`
                    }
                />
            </div>

            {t.items === 0 ? (
                <div className="card empty">
                    No work items in this range
                    {items.length === 0 ? ' yet: run the collector' : ''}.
                </div>
            ) : (
                <>
                    <section className="card">
                        <h2>
                            The <Term id="gap">gaps</Term>
                        </h2>
                        <p className="card-note">
                            CI and the review both start when the PR opens and run side by side, so
                            the merge is timed from whichever of the two answered last.
                        </p>
                        <div className="table-wrap">
                            <table>
                                <thead>
                                    <tr>
                                        <th>Gap</th>
                                        <th>From → to</th>
                                        <th className="r">Items</th>
                                        <th className="r">Median</th>
                                        <th className="r">p90</th>
                                        <th className="r">
                                            {t.growth.latest
                                                ? `${bucket_label(t.growth.latest)} vs ${bucket_label(t.growth.previous as string)}`
                                                : `Latest ${per} vs the one before`}
                                        </th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {GAPS.map(g => (
                                        <tr
                                            key={g.key}
                                            className={g.key === 'total' ? 'total-row' : undefined}
                                        >
                                            <td>
                                                <Term id={`gap_${g.key}`}>{g.label}</Term>
                                            </td>
                                            <td className="muted">
                                                {g.from} → {g.to}
                                            </td>
                                            <td className="r num">{t.overall[g.key].n}</td>
                                            <td className="r num">
                                                {short_duration(t.overall[g.key].median)}
                                            </td>
                                            <td className="r num">
                                                {short_duration(t.overall[g.key].p90)}
                                            </td>
                                            <td className="r num">
                                                {change_text(t.growth.changes[g.key])}
                                                {g.key === t.growth.grew && (
                                                    <span className="flag">grew most</span>
                                                )}
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </section>

                    <section className="card">
                        <h2>Over time, per {per}</h2>
                        <div className="legend">
                            <span>
                                <span className="swatch" style={{ background: MEDIAN_COLOR }} />
                                Median
                            </span>
                            <span>
                                <span className="swatch" style={{ background: P90_COLOR }} />
                                p90
                            </span>
                            <span>Each chart has its own scale.</span>
                        </div>
                        <div className="multiples">
                            {GAPS.map(g => {
                                const points: GapPoint[] = t.buckets.map(b => ({
                                    start: b.start,
                                    label: day_label(b.start),
                                    items: b.gaps[g.key].n,
                                    median: b.gaps[g.key].median,
                                    p90: b.gaps[g.key].p90
                                }));
                                return (
                                    <div key={g.key} className="multiple">
                                        <h3>{g.label}</h3>
                                        <div className="sub-inline">
                                            {g.from} → {g.to}
                                        </div>
                                        <GapChart
                                            title={`${g.label}: median and p90 per ${per}`}
                                            points={points}
                                        />
                                    </div>
                                );
                            })}
                        </div>
                    </section>

                    <section className="card">
                        <h2>Slowest items</h2>
                        {t.slowest.length === 0 ? (
                            <p className="empty">No item in this range has reached E2E yet.</p>
                        ) : (
                            <div className="table-wrap">
                                <table>
                                    <thead>
                                        <tr>
                                            <th>PR</th>
                                            <th>Issue</th>
                                            <th>Labelled</th>
                                            {GAPS.map(g => (
                                                <th key={g.key} className="r">
                                                    {g.label}
                                                </th>
                                            ))}
                                            <th className="r">Review rounds</th>
                                            <th className="r">Repairs</th>
                                            <th>
                                                <Term id="outcome" />
                                            </th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {t.slowest.map(s => (
                                            <tr key={s.pr}>
                                                <td>
                                                    <a href={`${repo}/pull/${s.pr}`}>#{s.pr}</a>{' '}
                                                    <Link
                                                        className="muted"
                                                        href={`${project_path(p.project, '/runs')}?pr=${s.pr}`}
                                                    >
                                                        runs
                                                    </Link>
                                                </td>
                                                <td>
                                                    {s.issue ? (
                                                        <a href={`${repo}/issues/${s.issue}`}>
                                                            #{s.issue}
                                                        </a>
                                                    ) : (
                                                        '–'
                                                    )}
                                                </td>
                                                <td>{when(s.labelled_at)}</td>
                                                {GAPS.map(g => (
                                                    <td
                                                        key={g.key}
                                                        className={`r num${g.key === 'total' ? ' strong' : ''}`}
                                                    >
                                                        {short_duration(s.gaps[g.key])}
                                                    </td>
                                                ))}
                                                <td className="r num">{s.review_rounds ?? '–'}</td>
                                                <td className="r num">{s.repairs ?? '–'}</td>
                                                <td>
                                                    <Outcome value={s.outcome} />
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        )}
                    </section>
                </>
            )}

            <Escapes items={items} days={days} end={w.end} now={w.now} repo={repo} />
        </>
    );
}

const KIND_LABEL: Record<string, string> = {
    fix: 'bug fix',
    repair: 'repair',
    security: 'security fix',
    revert: 'revert',
    reopened: 'issue reopened'
};

/** An escape's kind, marked with its glossary definition when it has one. */
function Kind({ kind }: { kind: string | null }) {
    if (!kind) return '–';
    const key = `escape_${kind}`;
    const label = KIND_LABEL[kind] ?? kind;
    return key in GLOSSARY ? <Term id={key as TermKey}>{label}</Term> : label;
}

/** Why a fix counted (#167): it named the PR, or the PR's lines it rewrote (kept as text). */
function Evidence({ note, stale }: { note: string | null; stale: boolean }) {
    if (stale) return <span className="muted">a shared file (older rule)</span>;
    if (!note) return '–';
    if (note === 'named') return 'names the PR or its issue';
    return (
        <span>
            rewrote <code>{note}</code>
        </span>
    );
}

/** The escape rate over time and the escapes with their evidence (#15, lib/escapes.mjs). */
function Escapes({
    items,
    days,
    end,
    now,
    repo
}: {
    items: WorkItem[];
    days: number;
    end: number;
    now: number;
    repo: string;
}) {
    const e = escape_rate(items, { days, now, end });
    const per = e.size === 'week' ? 'week' : 'day';
    const bars: BarDay[] = e.buckets.map(b => ({
        day: b.start,
        label: day_label(b.start),
        values: { escaped: b.escaped, held: b.decided - b.escaped }
    }));

    return (
        <section className="card">
            <h2>
                <Term id="escape">Escaped defects</Term>
            </h2>
            <p className="card-note">
                A merged agent PR escaped when, within 7 days of its merge, a bug fix, repair or
                security PR named it or its issue, or removed or changed a line it added (matched
                by content in the same file; lockfiles, <code>docs/</code>, <code>*.md</code>,
                test files, smoke scripts and short or punctuation-only lines don&apos;t count),
                a PR reverted it, or its issue was reopened. Sharing a file alone isn&apos;t
                enough. Decided once the 7 days have passed; check the evidence. Grouped by the{' '}
                {per} of the merge, UTC.
            </p>
            {e.stale > 0 && (
                <p className="card-note">
                    {e.stale} of the {e.decided} decided were decided under the older rule (any
                    shared file counted) and are being decided again, up to{' '}
                    {REDECIDE_PER_RUN} an hour per project; until then the rate mixes both.
                </p>
            )}
            <div className="tiles">
                <Tile
                    label={<Term id="escape_rate" />}
                    value={percent(e.rate)}
                    note={`${e.escaped} of ${e.decided} decided`}
                />
                <Tile
                    label="Not decided yet"
                    value={String(e.pending)}
                    note={
                        e.uncollected
                            ? `${e.waiting} merged under 7 days ago, ${e.uncollected} not collected yet`
                            : 'merged under 7 days ago'
                    }
                />
            </div>
            {e.decided === 0 ? (
                <p className="empty">
                    No merged item in this range is decided yet
                    {e.merged === 0
                        ? ''
                        : e.uncollected
                          ? ': the collector hasn’t decided the ones past their 7 days yet'
                          : ': they merged less than 7 days ago'}
                    .
                </p>
            ) : (
                <>
                    <BarChart
                        title={`Decided merged items per ${per}: escaped and not`}
                        days={bars}
                        series={[
                            { key: 'escaped', label: 'Escaped', color: 'var(--critical)' },
                            { key: 'held', label: 'No escape', color: 'var(--series-1)' }
                        ]}
                    />
                    <h3>The escapes</h3>
                    {e.escapes.length === 0 ? (
                        <p className="empty">None in this range.</p>
                    ) : (
                        <div className="table-wrap">
                            <table>
                                <thead>
                                    <tr>
                                        <th>PR</th>
                                        <th>Issue</th>
                                        <th>Merged</th>
                                        <th>Kind</th>
                                        <th>Fixed by</th>
                                        <th>Files</th>
                                        <th>Evidence</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {e.escapes.map(x => (
                                        <tr key={x.pr}>
                                            <td>
                                                <a href={`${repo}/pull/${x.pr}`}>#{x.pr}</a>
                                            </td>
                                            <td>
                                                {x.issue ? (
                                                    <a href={`${repo}/issues/${x.issue}`}>
                                                        #{x.issue}
                                                    </a>
                                                ) : (
                                                    '–'
                                                )}
                                            </td>
                                            <td>{when(x.merged_at)}</td>
                                            <td>
                                                <Kind kind={x.kind} />
                                            </td>
                                            <td>
                                                {x.by ? (
                                                    <a href={`${repo}/pull/${x.by}`}>#{x.by}</a>
                                                ) : (
                                                    '–'
                                                )}
                                            </td>
                                            <td>
                                                {x.files.length
                                                    ? x.files.map((f, i) => (
                                                          <span key={f}>
                                                              {i > 0 && ', '}
                                                              <code>{f}</code>
                                                          </span>
                                                      ))
                                                    : '–'}
                                            </td>
                                            <td>
                                                <Evidence note={x.note} stale={x.stale} />
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )}
                </>
            )}
        </section>
    );
}

function Tile({ label, value, note }: { label: React.ReactNode; value: string; note?: string }) {
    return (
        <div className="tile">
            <div className="tile-label">{label}</div>
            <div className="tile-value num">{value}</div>
            {note && <div className="tile-note">{note}</div>}
        </div>
    );
}
