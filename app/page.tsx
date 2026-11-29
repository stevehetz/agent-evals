import type { Metadata } from 'next';
import Link from 'next/link';
import { connection } from 'next/server';
import { Suspense } from 'react';
import { Term } from '@/components/term';
import {
    board_summaries,
    DONE_DAYS,
    DONE_SHOWN,
    finished_at,
    label_badges,
    pr_of,
    relative_time,
    work_groups,
    work_view
} from '@/lib/boards.mjs';
import { AgentPanel } from '@/components/agent-panel';
import { board_items, type BoardItem } from '@/lib/data';
import { parse_db_date } from '@/lib/dates.mjs';
import { bridge_url } from '@/lib/plan-stream.mjs';
import { session, sign_in_config } from '@/lib/session';

export const metadata: Metadata = { title: 'Work · agent-console' };

type Props = PageProps<'/'>;
interface Group {
    key: 'needs_you' | 'in_progress' | 'todo' | 'done';
    title: string;
    count: number;
    rows: BoardItem[];
    hidden: number;
}
interface Badge {
    name: string;
    tone: 'owner' | 'critical' | 'good' | 'muted';
}

function one(v: string | string[] | undefined): string {
    return (Array.isArray(v) ? v[0] : v) || '';
}

/** The Work page's URL for a board (or all of them) and whether Done is shown whole. */
function work_href(board: number | null, done_all = false): string {
    const params = new URLSearchParams();
    if (board !== null) params.set('board', String(board));
    if (done_all) params.set('done', 'all');
    const q = params.toString();
    return q ? `/?${q}` : '/';
}

/** Every board of the owner in one table (#30, #36): read-only; changes are made on GitHub. */
export default function WorkPage({ searchParams }: Props) {
    return (
        <>
            <h1>Work</h1>
            <p className="page-note">
                Every <Term id="board">board</Term>’s items in one table, by status: what needs
                you, In Progress, Todo (in board order) and Done (the last {DONE_DAYS} days). Read
                hourly from GitHub; change things there.
            </p>
            <Suspense fallback={<p className="empty">Loading boards…</p>}>
                <Work searchParams={searchParams} />
            </Suspense>
        </>
    );
}

/** What /auth/callback sends back when it gave no session (#38). */
const SIGN_IN_NOTICES: Record<string, string> = {
    denied: 'Only the owner can sign in; you can still read everything here.',
    failed: 'Signing in didn’t work. Try again.'
};

async function Work({ searchParams }: Pick<Props, 'searchParams'>) {
    await connection();
    const query = await searchParams;
    const signin = one(query.signin);
    const notice = Object.hasOwn(SIGN_IN_NOTICES, signin) ? SIGN_IN_NOTICES[signin] : null;
    return (
        <>
            {notice && (
                <p className="card notice" role="status">
                    {notice}
                </p>
            )}
            <Boards query={query} />
        </>
    );
}

/**
 * The Agent button and panel (#63): only for the signed-in owner, and only when the bridge's
 * address is set. The browser talks to the bridge on the Mac mini; this server never does.
 */
async function Agent() {
    await connection();
    if (!sign_in_config() || !(await session())) return null;
    const url = bridge_url(process.env.NEXT_PUBLIC_BRIDGE_URL);
    return url ? <AgentPanel bridge={url} /> : null;
}

async function Boards({ query }: { query: Awaited<Props['searchParams']> }) {
    let rows: BoardItem[];
    try {
        rows = await board_items();
    } catch {
        return (
            <div className="card empty">
                No board items yet: the collector hasn’t read the boards (it needs a token with
                read:project).
            </div>
        );
    }
    const wanted = Number(one(query.board));
    const done_all = one(query.done) === 'all';
    const all = work_view(rows);
    const now = all.now;
    const board = all.all_boards.some(b => b.board === wanted) ? wanted : null;
    const view = board === null ? all : work_view(rows, { now, board });
    const groups = work_groups(view, { done_all }) as Group[];
    const summaries = board_summaries(all);

    if (!all.all_boards.length) {
        return <div className="card empty">No boards with items yet.</div>;
    }

    return (
        <>
            <div className="controls">
                <nav className="seg wrap" aria-label="Boards">
                    <Link
                        href={work_href(null, done_all)}
                        aria-current={board === null ? 'true' : undefined}
                    >
                        All
                    </Link>
                    {all.all_boards.map(b => (
                        <Link
                            key={b.board}
                            href={work_href(b.board, done_all)}
                            aria-current={board === b.board ? 'true' : undefined}
                        >
                            {b.title}
                        </Link>
                    ))}
                </nav>
                <Suspense fallback={null}>
                    <Agent />
                </Suspense>
            </div>
            <p className="work-summary">
                <span className="muted">Todo · In Progress · Done:</span>
                {summaries.map(s => (
                    <Link
                        key={s.board}
                        href={work_href(s.board)}
                        aria-current={board === s.board ? 'true' : undefined}
                    >
                        {s.title}{' '}
                        <span className="num">
                            {s.todo} · {s.in_progress} · {s.done}
                        </span>
                    </Link>
                ))}
            </p>

            {groups.map(g => (
                <details key={g.key} className="card work-group" open>
                    <summary>
                        <h2>
                            {g.key === 'needs_you' ? <Term id="needs_you">{g.title}</Term> : g.title}{' '}
                            <span className="muted num">{g.count}</span>
                        </h2>
                    </summary>
                    {g.rows.length ? (
                        <WorkTable rows={g.rows} done={g.key === 'done'} now={now} />
                    ) : (
                        <p className="muted">
                            {g.key === 'needs_you' ? 'Nothing waiting on you.' : 'None'}
                        </p>
                    )}
                    {g.key === 'done' && g.hidden > 0 && (
                        <p className="work-more">
                            <Link href={work_href(board, true)}>Show all {g.count}</Link>
                        </p>
                    )}
                    {g.key === 'done' && done_all && g.count > DONE_SHOWN && (
                        <p className="work-more">
                            <Link href={work_href(board)}>Show the {DONE_SHOWN} newest</Link>
                        </p>
                    )}
                </details>
            ))}
        </>
    );
}

/** One group's rows: Title, Project, Labels, PR and Updated (when it closed, for Done). */
function WorkTable({ rows, done, now }: { rows: BoardItem[]; done: boolean; now: number }) {
    return (
        <table className="work-table">
            <thead>
                <tr>
                    <th className="c-title">Title</th>
                    <th className="c-project">Project</th>
                    <th className="c-labels wide">Labels</th>
                    <th className="c-pr wide">PR</th>
                    <th className="c-updated wide">{done ? 'Closed' : 'Updated'}</th>
                </tr>
            </thead>
            <tbody>
                {rows.map(item => (
                    <Row key={item.item_id} item={item} done={done} now={now} />
                ))}
            </tbody>
        </table>
    );
}

function Row({ item, done, now }: { item: BoardItem; done: boolean; now: number }) {
    const ref = item.repo && item.number ? `${item.repo.split('/')[1]}#${item.number}` : 'draft';
    const badges = label_badges(item) as Badge[];
    const pr = pr_of(item);
    const when = done ? finished_at(item) : parse_db_date(item.updated_at);
    const iso = Number.isFinite(when) ? new Date(when).toISOString() : undefined;
    const labels = badges.length ? <Labels badges={badges} /> : null;
    const pr_link = pr ? <PrLink pr={pr} /> : null;
    return (
        <tr>
            <td className="c-title">
                <div className="work-title">
                    {item.url ? <a href={item.url}>{item.title}</a> : item.title}{' '}
                    <span className="work-ref num">{ref}</span>
                </div>
                {(labels || pr_link) && (
                    <div className="work-sub">
                        {labels}
                        {pr_link}
                    </div>
                )}
            </td>
            <td className="c-project">
                {item.board_title || <span className="muted">{item.repo}</span>}
            </td>
            <td className="c-labels wide">{labels}</td>
            <td className="c-pr wide">{pr_link}</td>
            <td className="c-updated wide muted">
                <time dateTime={iso}>{relative_time(when, now)}</time>
            </td>
        </tr>
    );
}

/** Labels by meaning, always with their word: a dot for the owner's and the review's. */
function Labels({ badges }: { badges: Badge[] }) {
    return (
        <span className="work-labels">
            {badges.map(b => (
                <span key={b.name} className={`label tone-${b.tone}`}>
                    {b.tone !== 'muted' && <span className="dot" aria-hidden="true" />}
                    {b.name}
                </span>
            ))}
        </span>
    );
}

function PrLink({ pr }: { pr: { number: number; state: string; url: string } }) {
    return (
        <span className="work-pr">
            <a href={pr.url} className="num">
                #{pr.number}
            </a>{' '}
            <span className="muted">{pr.state}</span>
        </span>
    );
}
