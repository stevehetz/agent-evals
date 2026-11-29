import { notFound } from 'next/navigation';
import { connection } from 'next/server';
import { Suspense } from 'react';
import { Term } from '@/components/term';
import { eval_results, project as get_project, labels, work_items } from '@/lib/data';
import { eval_summary } from '@/lib/eval-stats.mjs';
import { day_label, money, percent, project_path, repo_url } from '@/lib/format';
import { JUDGE_MODEL } from '@/lib/judges.mjs';

type Props = PageProps<'/evals/[project]/evals'>;

export default function EvalsPage({ params }: Props) {
    return (
        <>
            <p className="page-note">
                Whether the agents&apos; PRs stay in scope, finish their issue and are good code,
                by LLM judges that are themselves checked against hand labels.
            </p>
            <Suspense fallback={<p className="empty">Loading the judges’ results…</p>}>
                <Evals params={params} />
            </Suspense>
        </>
    );
}

const VERDICT_WORD: Record<string, string> = {
    met: 'met',
    partly: 'partly',
    not_met: 'not met',
    cannot_tell: 'can’t tell'
};

async function Evals({ params }: { params: Props['params'] }) {
    await connection();
    const { project: slug } = await params;
    const p = await get_project(slug);
    if (!p) notFound();
    const repo = repo_url(p.repo);
    const [results, hand, items] = await Promise.all([
        eval_results(p.project),
        labels(p.project),
        work_items(p.project)
    ]);
    const s = eval_summary(results, hand, items);
    const judges = s.per_judge;

    return (
        <>
            <p className="sub-inline">
                Three LLM <Term id="judge">judges</Term> ({JUDGE_MODEL}) read each finished agent
                PR with its issue and score it. <Term id="hand_label">Hand labels</Term> check the
                judges themselves. {s.prs} PRs judged,{' '}
                {money(s.cost_usd)} so far. <a href={project_path(p.project, '/runs')}>Runs</a>{' '}
                have the agents’ own cost.
            </p>

            {s.prs === 0 ? (
                <div className="card empty">
                    No PR has been judged yet: run <code>npm run judge</code>.
                </div>
            ) : (
                <>
                    <div className="tiles">
                        {judges.map(j => (
                            <div className="tile" key={j.judge} title={j.question}>
                                <div className="tile-label">
                                    {j.label} <span className="muted">v{j.version}</span>
                                </div>
                                <div className="tile-value num">{percent(j.pass_rate)}</div>
                                <div className="tile-note">
                                    <Term id="pass_rate">{`${j.passed} of ${j.decided} passed`}</Term>{' '}
                                    · mean <Term id="score">score</Term>{' '}
                                    {j.mean_score === null ? '–' : j.mean_score.toFixed(2)}
                                    {j.no_score ? ` · ${j.no_score} not scored` : ''}
                                </div>
                            </div>
                        ))}
                    </div>

                    <section className="card">
                        <h2>
                            <Term id="agreement" /> with hand labels
                        </h2>
                        <p className="card-note">
                            How often each judge’s pass or fail matches the owner’s own, over PRs
                            labelled by hand. A judge that rarely agrees isn’t worth reading.
                        </p>
                        {judges.every(j => j.agreement.n === 0) ? (
                            <p className="empty">
                                No hand labels yet
                                {judges.some(j => j.labels_waiting)
                                    ? `: ${s.labelled_prs ? '' : 'the sampled PRs are '}waiting in the labels table in InvokeDB (set passed to 1 or 0)`
                                    : ': run npm run judge -- --sample-labels 15, then fill in passed (1 or 0) in the labels table in InvokeDB'}
                                .
                            </p>
                        ) : (
                            <div className="table-wrap">
                                <table>
                                    <thead>
                                        <tr>
                                            <th>Judge</th>
                                            <th className="r">Labelled</th>
                                            <th className="r">Agreement</th>
                                            <th className="r">Judge stricter</th>
                                            <th className="r">Judge looser</th>
                                            <th className="r">Waiting</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {judges.map(j => (
                                            <tr key={j.judge}>
                                                <td>{j.label}</td>
                                                <td className="r num">{j.agreement.n}</td>
                                                <td className="r num">
                                                    {percent(j.agreement.rate)}
                                                </td>
                                                <td className="r num">{j.agreement.stricter}</td>
                                                <td className="r num">{j.agreement.looser}</td>
                                                <td className="r num">{j.labels_waiting}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        )}
                    </section>

                    <section className="card">
                        <h2>
                            <Term id="pass_rate" /> by week
                        </h2>
                        <p className="card-note">
                            By the week the PR merged (or opened, if it was closed), UTC. Each
                            cell is the pass rate and how many PRs it’s over.
                        </p>
                        <div className="table-wrap">
                            <table>
                                <thead>
                                    <tr>
                                        <th>Week of</th>
                                        {judges.map(j => (
                                            <th key={j.judge} className="r">
                                                {j.label}
                                            </th>
                                        ))}
                                    </tr>
                                </thead>
                                <tbody>
                                    {[...s.by_week].reverse().map(w => (
                                        <tr key={w.week}>
                                            <td>{day_label(w.week)}</td>
                                            {judges.map(j => {
                                                const c = w.judges[j.judge];
                                                return (
                                                    <td key={j.judge} className="r num">
                                                        {c ? `${percent(c.rate)} (${c.decided})` : '–'}
                                                    </td>
                                                );
                                            })}
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </section>

                    <section className="card">
                        <h2>Failed judgments</h2>
                        <p className="card-note">
                            The lowest scores first, with the judge’s reasoning. Open one for the
                            details it found.
                        </p>
                        {s.failed.length === 0 ? (
                            <p className="empty">No PR failed a judge.</p>
                        ) : (
                            <ul className="judgments">
                                {s.failed.map(f => (
                                    <li key={`${f.pr}-${f.judge}`}>
                                        <div className="judgment-head">
                                            <a href={`${repo}/pull/${f.pr}`}>#{f.pr}</a>
                                            {f.issue ? (
                                                <span className="muted">
                                                    {' '}
                                                    for <a href={`${repo}/issues/${f.issue}`}>#{f.issue}</a>
                                                </span>
                                            ) : null}
                                            <span className="badge fail">{f.label}</span>
                                            <span className="muted num">
                                                score {f.score === null ? '–' : f.score.toFixed(2)}
                                            </span>
                                        </div>
                                        <p>{f.reasoning}</p>
                                        <Details judge={f.judge} details={f.details} />
                                    </li>
                                ))}
                            </ul>
                        )}
                    </section>
                </>
            )}
        </>
    );
}

type Detail = {
    items?: { text: string; verdict: string; evidence: string }[];
    extras?: { file: string; what: string }[];
    findings?: { file: string; problem: string; severity: string }[];
    tests?: string;
    rating?: number;
};

/** What a judge found, by judge: the checklist, the extras or the findings. */
function Details({ judge, details }: { judge: string; details: Detail | null }) {
    if (!details) return null;
    if (judge === 'done_when' && details.items?.length) {
        return (
            <details>
                <summary>The checklist</summary>
                <ul>
                    {details.items.map((i, k) => (
                        <li key={k}>
                            <span className={`badge ${i.verdict}`}>
                                {VERDICT_WORD[i.verdict] ?? i.verdict}
                            </span>{' '}
                            {i.text}
                            {i.evidence ? <div className="muted">{i.evidence}</div> : null}
                        </li>
                    ))}
                </ul>
            </details>
        );
    }
    if (judge === 'scope' && details.extras?.length) {
        return (
            <details>
                <summary>Extras ({details.extras.length})</summary>
                <ul>
                    {details.extras.map((e, k) => (
                        <li key={k}>
                            <code>{e.file}</code>: {e.what}
                        </li>
                    ))}
                </ul>
            </details>
        );
    }
    if (judge === 'quality') {
        return (
            <details>
                <summary>
                    Rated {details.rating}/5, tests {details.tests?.replace('_', ' ')}
                    {details.findings?.length ? `, ${details.findings.length} findings` : ''}
                </summary>
                <ul>
                    {(details.findings ?? []).map((f, k) => (
                        <li key={k}>
                            <span className={`badge ${f.severity}`}>{f.severity}</span>{' '}
                            <code>{f.file}</code>: {f.problem}
                        </li>
                    ))}
                </ul>
            </details>
        );
    }
    return null;
}
