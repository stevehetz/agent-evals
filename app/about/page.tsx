import type { Metadata } from 'next';
import Link from 'next/link';
import { entries, GROUPS } from '@/lib/glossary';

export const metadata: Metadata = { title: 'About · agent-console' };

/** What agent-console is, where its data comes from, the glossary and how a project is added. */
export default function AboutPage() {
    return (
        <div className="prose">
            <h1>About</h1>
            <p className="sub">
                agent-console is the console for a team of AI coding agents: what they’re working
                on across every board, and how they do it: how often they succeed, what they
                cost, how long a change takes to prove itself, how many of their merges needed
                fixing, and what LLM judges make of their pull requests.
            </p>

            <section className="card">
                <h2>What’s here</h2>
                <dl className="glossary">
                    <dt>
                        <Link href="/">Work</Link>
                    </dt>
                    <dd>
                        Every Project board in one table, grouped into Needs you, In Progress, Todo,
                        Backlog and Done. Backlog is on a board but not planned yet (closed until
                        you open it); the agents only work an item labelled <code>agent</code>,
                        whatever its Status. Needs you is anything waiting on the owner: a PR held for review
                        (<code>needs-owner</code>), an agent that got stuck (<code>agent-stuck</code>)
                        or a task only a person can do (<code>you</code>).
                    </dd>
                    <dt>
                        <Link href="/evals">Evals</Link>
                    </dt>
                    <dd>
                        How the agents do, per project or all together: runs, cost and success
                        rate, each run’s trace, time to signal, escaped defects and what the LLM
                        judges make of each PR. Pick a project from the Project menu.
                    </dd>
                </dl>
            </section>

            <section className="card">
                <h2>How the agents work</h2>
                <p>
                    Each project runs{' '}
                    <a href="https://github.com/stevehetzl/agent-pipeline">agent-pipeline</a>: GitHub
                    Actions workflows in which Claude Code works the repo’s issues. The owner hands an
                    issue over by labelling it <code>agent</code>; from there:
                </p>
                <ol>
                    <li>
                        <strong>Queue</strong> starts one issue at a time, in board order.
                    </li>
                    <li>
                        <strong>Implement</strong> branches, makes the change, runs the checks and
                        opens a PR labelled <code>agent-pr</code>.
                    </li>
                    <li>
                        <strong>Review</strong> (another Claude run) labels the PR{' '}
                        <code>review-ok</code> or <code>review-changes</code>.
                    </li>
                    <li>
                        <strong>Revise</strong> answers the review (two rounds at most),{' '}
                        <strong>repair</strong> fixes failed CI and <strong>resolve</strong> fixes
                        merge conflicts.
                    </li>
                    <li>
                        <strong>Auto-merge</strong> merges once CI passes and the review says{' '}
                        <code>review-ok</code>. A PR labelled <code>hold</code> waits for the owner,
                        and one touching a held path (such as <code>.github/</code>) is labelled{' '}
                        <code>needs-owner</code> instead.
                    </li>
                </ol>
                <p>
                    Security fixes and dependency updates open their own PRs on a schedule. An
                    issue an agent files as a follow-up is labelled <code>agent-found</code>.
                </p>
            </section>

            <section className="card">
                <h2>Where the data comes from</h2>
                <p>
                    Each project under Evals is a GitHub repo on the pipeline. Every hour a
                    collector reads it: each agent job and its log becomes a run with its trace,
                    and each agent pull request a work item with the times of its steps. Three LLM
                    judges then score the finished PRs. Everything is stored in{' '}
                    <a href="https://invokedb.com">InvokeDB</a>, and this app reads it from there.
                </p>
                <p>
                    Work reads the owner’s Project boards live from GitHub, not from InvokeDB: each
                    read is kept for 30 seconds, and the page refreshes itself every minute while
                    it’s open.
                </p>
                <p>
                    To add a project: <code>node scripts/projects.mjs add &lt;slug&gt; --repo
                    owner/name --workflows a,b</code> (plus its agent PR label and CI, deploy and
                    E2E workflows, if it has them); the next hourly collect backfills it.
                </p>
            </section>

            <section className="card">
                <h2>Signing in</h2>
                <p>
                    Everything here can be read without an account. Signing in with GitHub is for
                    the owner only: it’s how changes are made from here rather than on GitHub.
                    So far there is one: on Work, the owner can add or remove the{' '}
                    <code>agent</code> label on an open issue (“+ agent” or “agent ×”), which
                    hands it to the agents or takes it back, written to GitHub as the owner.
                    Anyone else who signs in keeps the read-only view.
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
