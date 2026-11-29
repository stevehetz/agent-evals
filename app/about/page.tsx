import type { Metadata } from 'next';
import Link from 'next/link';
import { entries, GROUPS } from '@/lib/glossary';

export const metadata: Metadata = { title: 'How to read this · agent-console' };

/** What agent-console is, where its data comes from, the glossary and how a project is added. */
export default function AboutPage() {
    return (
        <div className="prose">
            <h1>How to read this</h1>
            <p className="sub">
                agent-console is the console for a team of AI coding agents: what they’re working
                on across every board, and how they do it: how often they succeed, what they
                cost, how long a change takes to prove itself, how many of their merges needed
                fixing, and what LLM judges make of their pull requests.
            </p>

            <section className="card">
                <h2>Where the data comes from</h2>
                <p>
                    Each project under <Link href="/evals">Evals</Link> is a GitHub repo whose agents are Claude Code
                    running in GitHub Actions. Every hour a collector reads the repo: each agent job
                    and its log becomes a run with its trace, and each agent pull request a work
                    item with the times of its steps. Three LLM judges then score the finished
                    PRs. Everything is stored in <a href="https://invokedb.com">InvokeDB</a>, and
                    this app reads it from there.
                </p>
                <p>
                    The <Link href="/">Work</Link> page, the home page, reads the owner’s Project boards the
                    same way, every hour: each board’s Todo, In Progress and recently done items in
                    one view, and what needs the owner. It only shows them; changes are made on
                    GitHub.
                </p>
                <p>
                    To add a project: <code>node scripts/projects.mjs add &lt;slug&gt; --repo
                    owner/name --workflows a,b</code> (plus its agent PR label and CI, deploy and
                    E2E workflows, if it has them); the next hourly collect backfills it.
                </p>
            </section>

            <section className="card">
                <h2>Glossary</h2>
                <p className="card-note">
                    The same definitions show when you hover, focus or tap a term marked with a
                    dotted underline.
                </p>
                {GROUPS.map(g => (
                    <div key={g}>
                        <h3>{g}</h3>
                        <dl className="glossary">
                            {entries(g).map(([key, e]) => (
                                <div key={key} style={{ display: 'contents' }}>
                                    <dt id={key}>{e.term}</dt>
                                    <dd>{e.definition}</dd>
                                </div>
                            ))}
                        </dl>
                    </div>
                ))}
            </section>
        </div>
    );
}
