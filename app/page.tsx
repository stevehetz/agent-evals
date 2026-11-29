import Link from 'next/link';
import { connection } from 'next/server';
import { Suspense } from 'react';
import { all_runs, projects } from '@/lib/data';
import { parse_db_date } from '@/lib/dates.mjs';
import { money, percent, project_path, when } from '@/lib/format';
import { overview } from '@/lib/stats.mjs';

export default function HomePage() {
    return (
        <>
            <h1>Projects</h1>
            <p className="sub">
                Tracing and evaluation of AI agents. Each project is a GitHub repo whose agents
                are Claude Code in GitHub Actions. Numbers are for the last 30 days. New to
                this? <Link href="/about">How to read this</Link> explains the terms.
            </p>
            <Suspense fallback={<p className="empty">Loading projects…</p>}>
                <Projects />
            </Suspense>
        </>
    );
}

async function Projects() {
    await connection();
    const list = await projects();
    if (!list.length) {
        return <div className="card empty">No projects yet (scripts/projects.mjs add).</div>;
    }
    const rows = await Promise.all(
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
            return { p, totals: o.totals, last };
        })
    );

    return (
        <div className="project-list">
            {rows.map(({ p, totals, last }) => (
                <Link key={p.project} href={project_path(p.project)} className="card project-card">
                    <div className="project-head">
                        <h2>{p.name}</h2>
                        <span className="sub-inline">{p.repo}</span>
                    </div>
                    {p.description && <p className="project-desc">{p.description}</p>}
                    <dl className="project-stats">
                        <div>
                            <dt>Runs</dt>
                            <dd className="num">{totals.runs.toLocaleString('en-US')}</dd>
                        </div>
                        <div>
                            <dt>Cost</dt>
                            <dd className="num">{money(totals.cost, 0)}</dd>
                        </div>
                        <div>
                            <dt>Success</dt>
                            <dd className="num">{percent(totals.success_rate)}</dd>
                        </div>
                        <div>
                            <dt>Last run</dt>
                            <dd className="num">{last ? `${when(last)} UTC` : '–'}</dd>
                        </div>
                    </dl>
                </Link>
            ))}
        </div>
    );
}
