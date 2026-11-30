import type { Metadata } from 'next';
import Link from 'next/link';
import { connection } from 'next/server';
import { Suspense } from 'react';
import { Term } from '@/components/term';
import { all_runs, projects } from '@/lib/data';
import { parse_db_date } from '@/lib/dates.mjs';
import { parse_sort, PROJECT_COLUMNS, sort_href, sort_projects } from '@/lib/evals-nav.mjs';
import { money, percent, project_path, repo_url, when } from '@/lib/format';
import { is_replay_project } from '@/lib/projects.mjs';
import { overview } from '@/lib/stats.mjs';

export const metadata: Metadata = { title: 'Evals · agent-console' };

type Props = PageProps<'/evals'>;

interface Row {
    project: string;
    name: string;
    repo: string;
    runs: number;
    cost: number;
    success_rate: number | null;
    last_ms: number | null;
    last: string | null;
}

function one(v: string | string[] | undefined): string | undefined {
    return Array.isArray(v) ? v[0] : v;
}

/** Every project in one table (#49): its runs, cost and success over 30 days, and its last run. */
export default function EvalsPage({ searchParams }: Props) {
    return (
        <>
            <h1>Evals</h1>
            <p className="page-note">
                How each <Term id="project">project</Term>’s agents do: how much they run, what
                they cost and how often they succeed, over the last 30 days. Pick one for its
                runs, time to signal and judges, or see <Link href="/evals/replay">Replay</Link>{' '}
                for how a change to the pipeline does on past issues. New to this?{' '}
                <Link href="/about">About</Link> explains the terms.
            </p>
            <Suspense fallback={<p className="empty">Loading projects…</p>}>
                <Projects searchParams={searchParams} />
            </Suspense>
        </>
    );
}

async function Projects({ searchParams }: Pick<Props, 'searchParams'>) {
    await connection();
    const query = await searchParams;
    // The replay project's runs (#106) are replays, not work: they don't count among the projects
    const list = (await projects()).filter(p => !is_replay_project(p.project));
    if (!list.length) {
        return <div className="card empty">No projects yet (scripts/projects.mjs add).</div>;
    }
    const rows: Row[] = await Promise.all(
        list.map(async p => {
            const runs = await all_runs(p.project);
            const o = overview(runs, { days: 30, order: p.agent_workflows });
            const last = runs.reduce<string | null>(
                (newest, r) =>
                    !newest || parse_db_date(r.started_at) > parse_db_date(newest)
                        ? r.started_at
                        : newest,
                null
            );
            const last_ms = last ? parse_db_date(last) : NaN;
            return {
                project: p.project,
                name: p.name,
                repo: p.repo,
                runs: o.totals.runs,
                cost: o.totals.cost,
                success_rate: o.totals.success_rate,
                last_ms: Number.isFinite(last_ms) ? last_ms : null,
                last
            };
        })
    );
    const sort = parse_sort(one(query.sort), one(query.dir));
    const sorted = sort_projects(rows, sort);

    return (
        <section className="card">
            <div className="table-wrap">
                <table className="projects-table">
                    <thead>
                        <tr>
                            {PROJECT_COLUMNS.map(c => {
                                const on = sort.key === c.key;
                                const arrow = on ? (sort.dir === 'asc' ? ' ↑' : ' ↓') : '';
                                return (
                                    <th
                                        key={c.key}
                                        className={c.text ? undefined : 'r'}
                                        aria-sort={
                                            on
                                                ? sort.dir === 'asc'
                                                    ? 'ascending'
                                                    : 'descending'
                                                : undefined
                                        }
                                    >
                                        <Link href={sort_href(sort, c.key)} className="sort">
                                            {c.label}
                                            {arrow}
                                        </Link>
                                    </th>
                                );
                            })}
                        </tr>
                    </thead>
                    <tbody>
                        {sorted.map(r => (
                            <tr key={r.project}>
                                <td>
                                    <Link href={project_path(r.project)}>{r.name}</Link>
                                </td>
                                <td>
                                    <a href={repo_url(r.repo)} className="muted">
                                        {r.repo}
                                    </a>
                                </td>
                                <td className="r num">{r.runs.toLocaleString('en-US')}</td>
                                <td className="r num">{money(r.cost, 0)}</td>
                                <td className="r num">{percent(r.success_rate)}</td>
                                <td className="r num">{r.last ? `${when(r.last)} UTC` : '–'}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
        </section>
    );
}
