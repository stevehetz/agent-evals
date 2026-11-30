import type { Metadata } from 'next';
import Link from 'next/link';
import { connection } from 'next/server';
import { Suspense } from 'react';
import { Term } from '@/components/term';
import { eval_cases, eval_results, work_items } from '@/lib/data';
import { duration, money, percent, project_path, repo_url } from '@/lib/format';
import { JUDGES } from '@/lib/judges.mjs';
import { REPLAY_PROJECT } from '@/lib/projects.mjs';
import {
    case_outcomes,
    case_refs,
    compare_labels,
    default_labels,
    replay_labels,
    replay_prs,
    SANDBOX_REPO
} from '@/lib/replay.mjs';

export const metadata: Metadata = { title: 'Replay · Evals · agent-console' };

type Props = PageProps<'/evals/replay'>;

interface Outcome {
    case_id: string;
    judges?: Record<string, 0 | 1 | null>;
    checks?: 0 | 1 | null;
    cost_usd?: number | null;
    duration_ms?: number | null;
    num_turns?: number | null;
}

interface Summary {
    cases: number;
    judges: Record<string, number | null>;
    checks: number | null;
    median_cost_usd: number | null;
    median_duration_ms: number | null;
    median_turns: number | null;
}

function one(v: string | string[] | undefined): string | undefined {
    return Array.isArray(v) ? v[0] : v;
}

/**
 * The replay suite's comparison (#107): two labels (configurations of the pipeline replayed on
 * the same past issues, #86) side by side, and per case what got worse. A static segment, so it
 * takes `/evals/replay` from the `replay` project's overview; its other tabs stay.
 */
export default function ReplayPage({ searchParams }: Props) {
    return (
        <>
            <header className="project-header">
                <h1>Replay</h1>
                <p className="sub">
                    <a href={repo_url(SANDBOX_REPO)}>{SANDBOX_REPO}</a> ·{' '}
                    <Link href={project_path(REPLAY_PROJECT, '/runs')}>Runs</Link>
                </p>
            </header>
            <p className="page-note">
                Whether a change to the pipeline made the agents worse: the same past issues
                replayed under two <Term id="replay_label">labels</Term>, judged the same way.
            </p>
            <Suspense fallback={<p className="empty">Loading the replays…</p>}>
                <Replay searchParams={searchParams} />
            </Suspense>
        </>
    );
}

async function Replay({ searchParams }: Pick<Props, 'searchParams'>) {
    await connection();
    const query = await searchParams;
    const [items, results, cases] = await Promise.all([
        work_items(REPLAY_PROJECT),
        eval_results(REPLAY_PROJECT),
        eval_cases()
    ]);
    const labels = replay_labels(items);
    if (!labels.length) {
        return (
            <div className="card empty">
                No replay results yet. Replay the cases under a label with{' '}
                <code>
                    npm run replay -- --dataset replay-v1 --label v1-&lt;date&gt; --ref v1
                </code>{' '}
                (a baseline), then again with a new label and the <code>--ref</code> (or{' '}
                <code>--model</code>) to try. The hourly collect and <code>npm run judge</code>{' '}
                bring the results here.
            </div>
        );
    }

    const pick = default_labels(labels, { a: one(query.a), b: one(query.b) });
    const outcomes = case_outcomes(items, results) as Record<string, Outcome[]>;
    const cmp = compare_labels(outcomes[pick.a ?? ''] ?? [], outcomes[pick.b ?? ''] ?? []);
    const refs = case_refs(cases);
    const prs = replay_prs(items);
    const sandbox = repo_url(SANDBOX_REPO);
    const cols = [
        { label: pick.a, s: cmp.a as Summary },
        { label: pick.b, s: cmp.b as Summary }
    ];

    return (
        <>
            <form className="controls" action="/evals/replay">
                <label className="sub-inline" htmlFor="replay-a">
                    Baseline
                </label>
                <select id="replay-a" name="a" defaultValue={pick.a ?? ''}>
                    {labels.map(l => (
                        <option key={l.label} value={l.label}>
                            {l.label} ({l.cases})
                        </option>
                    ))}
                </select>
                <label className="sub-inline" htmlFor="replay-b">
                    against
                </label>
                <select id="replay-b" name="b" defaultValue={pick.b ?? ''}>
                    {labels.map(l => (
                        <option key={l.label} value={l.label}>
                            {l.label} ({l.cases})
                        </option>
                    ))}
                </select>
                <button type="submit">Compare</button>
                <span className="sub-inline">
                    By default the newest label against the last v1 baseline (a label named{' '}
                    <code>v1…</code>).
                </span>
            </form>

            {pick.a === null ? (
                <p className="sub-inline">
                    Only one label so far: replay another to compare it with.
                </p>
            ) : null}

            <section className="card">
                <h2>Labels</h2>
                <p className="card-note">
                    Pass rates over the cases each judge could score; medians over the cases that
                    have them.
                </p>
                <div className="table-wrap">
                    <table>
                        <thead>
                            <tr>
                                <th>Measure</th>
                                {cols.map((c, i) => (
                                    <th key={i} className="r">
                                        {c.label ?? '–'}
                                    </th>
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            <tr>
                                <td>Cases</td>
                                {cols.map((c, i) => (
                                    <td key={i} className="r num">
                                        {c.label ? c.s.cases : '–'}
                                    </td>
                                ))}
                            </tr>
                            {JUDGES.map(j => (
                                <tr key={j.judge}>
                                    <td>
                                        {j.label} <Term id="pass_rate">pass rate</Term>
                                    </td>
                                    {cols.map((c, i) => (
                                        <td key={i} className="r num">
                                            {c.label ? percent(c.s.judges[j.judge]) : '–'}
                                        </td>
                                    ))}
                                </tr>
                            ))}
                            <tr>
                                <td>
                                    <Term id="replay_checks">Checks</Term> passed
                                </td>
                                {cols.map((c, i) => (
                                    <td key={i} className="r num">
                                        {c.label ? percent(c.s.checks) : '–'}
                                    </td>
                                ))}
                            </tr>
                            <tr>
                                <td>
                                    <Term id="median">Median</Term> <Term id="cost">cost</Term>
                                </td>
                                {cols.map((c, i) => (
                                    <td key={i} className="r num">
                                        {c.label ? money(c.s.median_cost_usd) : '–'}
                                    </td>
                                ))}
                            </tr>
                            <tr>
                                <td>Median duration</td>
                                {cols.map((c, i) => (
                                    <td key={i} className="r num">
                                        {c.label ? duration(c.s.median_duration_ms) : '–'}
                                    </td>
                                ))}
                            </tr>
                            <tr>
                                <td>
                                    Median <Term id="turns">turns</Term>
                                </td>
                                {cols.map((c, i) => (
                                    <td key={i} className="r num">
                                        {c.label && c.s.median_turns !== null
                                            ? Math.round(c.s.median_turns)
                                            : '–'}
                                    </td>
                                ))}
                            </tr>
                        </tbody>
                    </table>
                </div>
            </section>

            <section className="card">
                <h2>Cases</h2>
                <p className="card-note">
                    Each case under both labels.{' '}
                    {cmp.worse
                        ? `${cmp.worse} got worse (highlighted): ${pick.b} failed a judge or the checks that ${pick.a} passed.`
                        : pick.a
                          ? `None got worse under ${pick.b}.`
                          : ''}
                </p>
                <div className="table-wrap">
                    <table className="replay-cases">
                        <thead>
                            <tr>
                                <th>Case</th>
                                <th>Reference</th>
                                <th>{pick.a ?? '–'}</th>
                                <th>{pick.b ?? '–'}</th>
                            </tr>
                        </thead>
                        <tbody>
                            {cmp.cases.map(c => {
                                const ref = refs.get(c.case_id);
                                return (
                                    <tr key={c.case_id} className={c.worse ? 'worse' : undefined}>
                                        <td>
                                            <div>{ref?.title ?? c.case_id}</div>
                                            <div className="muted">
                                                <code>{c.case_id}</code>
                                            </div>
                                            {c.worse ? (
                                                <span className="badge fail">
                                                    Worse: {c.lost.map(lost_word).join(', ')}
                                                </span>
                                            ) : null}
                                        </td>
                                        <td>
                                            {ref?.repo && ref.pr ? (
                                                <a href={`${repo_url(ref.repo)}/pull/${ref.pr}`}>
                                                    #{ref.pr}
                                                </a>
                                            ) : (
                                                '–'
                                            )}
                                        </td>
                                        <OutcomeCell
                                            outcome={c.a as Outcome | null}
                                            pr={pick.a ? prs.get(pick.a)?.get(c.case_id) : undefined}
                                            sandbox={sandbox}
                                            lost={[]}
                                        />
                                        <OutcomeCell
                                            outcome={c.b as Outcome | null}
                                            pr={pick.b ? prs.get(pick.b)?.get(c.case_id) : undefined}
                                            sandbox={sandbox}
                                            lost={c.lost}
                                        />
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            </section>
        </>
    );
}

function lost_word(key: string): string {
    if (key === 'checks') return 'checks';
    return JUDGES.find(j => j.judge === key)?.label ?? key;
}

const VERDICT = (v: 0 | 1 | null | undefined) =>
    v === 1 ? { cls: 'met', word: 'pass' } : v === 0 ? { cls: 'fail', word: 'fail' } : null;

/** One label's outcome of a case: its replay PR, each judge and the checks, and its totals. */
function OutcomeCell({
    outcome,
    pr,
    sandbox,
    lost
}: {
    outcome: Outcome | null;
    pr: number | undefined;
    sandbox: string;
    lost: string[];
}) {
    if (!outcome) return <td className="muted">not replayed</td>;
    const marks = [
        ...JUDGES.map(j => ({ key: j.judge, name: j.label, v: outcome.judges?.[j.judge] })),
        { key: 'checks', name: 'Checks', v: outcome.checks }
    ];
    return (
        <td>
            <div>{pr ? <a href={`${sandbox}/pull/${pr}`}>#{pr}</a> : <span className="muted">no PR</span>}</div>
            <ul className="replay-marks">
                {marks.map(m => {
                    const v = VERDICT(m.v);
                    return (
                        <li key={m.key} className={lost.includes(m.key) ? 'lost' : undefined}>
                            {v ? (
                                <span className={`badge ${v.cls}`}>
                                    {m.name} {v.word}
                                </span>
                            ) : (
                                <span className="badge">{m.name} –</span>
                            )}
                        </li>
                    );
                })}
            </ul>
            <div className="muted num">
                {money(outcome.cost_usd ?? null)} · {duration(outcome.duration_ms ?? null)} ·{' '}
                {outcome.num_turns ?? '–'} turns
            </div>
        </td>
    );
}
