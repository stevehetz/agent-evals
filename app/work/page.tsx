import type { Metadata } from 'next';
import Link from 'next/link';
import { connection } from 'next/server';
import { Suspense } from 'react';
import { Term } from '@/components/term';
import {
    AGENT_LABELS,
    board_url,
    COLUMNS,
    DONE_DAYS,
    finished_at,
    labels_of,
    relative_time,
    work_view
} from '@/lib/boards.mjs';
import { board_items, type BoardItem } from '@/lib/data';

export const metadata: Metadata = { title: 'Work · agent-console' };

/** Done items shown per board; the rest are a link to the board on GitHub. */
const DONE_SHOWN = 5;

type Props = PageProps<'/work'>;
type ColumnKey = 'todo' | 'in_progress' | 'done';
interface Board {
    board: number;
    title: string;
    repos: string[];
    columns: Record<ColumnKey, BoardItem[]>;
    older_done: number;
}

function one(v: string | string[] | undefined): string {
    return (Array.isArray(v) ? v[0] : v) || '';
}

/** Every board of the owner in one view (#30): read-only; changes are made on GitHub. */
export default function WorkPage({ searchParams }: Props) {
    return (
        <>
            <h1>Work</h1>
            <p className="page-note">
                Every <Term id="board">board</Term>’s Todo, In Progress and Done (the last{' '}
                {DONE_DAYS} days) in one place, in board order. Read hourly from GitHub; change
                things there.
            </p>
            <Suspense fallback={<p className="empty">Loading boards…</p>}>
                <Work searchParams={searchParams} />
            </Suspense>
        </>
    );
}

async function Work({ searchParams }: Pick<Props, 'searchParams'>) {
    await connection();
    const query = await searchParams;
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
    const all = work_view(rows);
    const now = all.now;
    const board = all.all_boards.some(b => b.board === wanted) ? wanted : null;
    const view = board === null ? all : work_view(rows, { now, board });
    const boards = view.boards as Board[];
    const needs = view.needs_you as BoardItem[];

    if (!all.all_boards.length) {
        return <div className="card empty">No boards with items yet.</div>;
    }

    return (
        <>
            <nav className="controls" aria-label="Boards">
                <div className="seg wrap">
                    <Link href="/work" aria-current={board === null ? 'true' : undefined}>
                        All
                    </Link>
                    {all.all_boards.map(b => (
                        <Link
                            key={b.board}
                            href={`/work?board=${b.board}`}
                            aria-current={board === b.board ? 'true' : undefined}
                        >
                            {b.title}
                        </Link>
                    ))}
                </div>
            </nav>

            <section className="card">
                <h2>
                    <Term id="needs_you">Needs you</Term>{' '}
                    <span className="muted num">{needs.length}</span>
                </h2>
                {needs.length ? (
                    <ul className="work-list">
                        {needs.map(item => (
                            <Item key={item.item_id} item={item} show_board />
                        ))}
                    </ul>
                ) : (
                    <p className="muted">Nothing waiting on you.</p>
                )}
            </section>

            {boards.map(b => (
                <section key={b.board} className="card">
                    <div className="project-head">
                        <h2>{b.title}</h2>
                        <span className="sub-inline">{b.repos.join(', ')}</span>
                    </div>
                    <div className="work-columns">
                        {COLUMNS.map(c => {
                            const key = c.key as ColumnKey;
                            const items = b.columns[key];
                            const shown = key === 'done' ? items.slice(0, DONE_SHOWN) : items;
                            const more = items.length - shown.length;
                            const url = more > 0 ? board_url(b) : null;
                            const more_text = `${more} more done in the last ${DONE_DAYS} days`;
                            return (
                                <div key={key} className="work-column">
                                    <h3>
                                        {c.title} <span className="muted num">{items.length}</span>
                                    </h3>
                                    {items.length ? (
                                        <ul className="work-list">
                                            {shown.map(item =>
                                                key === 'done' ? (
                                                    <DoneItem
                                                        key={item.item_id}
                                                        item={item}
                                                        now={now}
                                                    />
                                                ) : (
                                                    <Item key={item.item_id} item={item} />
                                                )
                                            )}
                                        </ul>
                                    ) : (
                                        <p className="muted">None</p>
                                    )}
                                    {more > 0 && (
                                        <p className="work-more">
                                            {url ? <a href={url}>{more_text}</a> : more_text}
                                        </p>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                </section>
            ))}
        </>
    );
}

/** One issue, PR or draft: its title (a link), where it is, its agent labels and its PR. */
function Item({ item, show_board = false }: { item: BoardItem; show_board?: boolean }) {
    const repo = item.repo ? item.repo.split('/')[1] : null;
    const ref = repo && item.number ? `${repo}#${item.number}` : 'draft';
    const badges = labels_of(item).filter((l: string) => AGENT_LABELS.includes(l));
    return (
        <li>
            <div className="work-title">
                {item.url ? <a href={item.url}>{item.title}</a> : item.title}
            </div>
            <div className="work-meta">
                <span className="num">{ref}</span>
                {item.kind === 'pr' && <span className="label">PR</span>}
                {show_board && item.board_title && <span>{item.board_title}</span>}
                {item.pr && item.repo && (
                    <a href={`https://github.com/${item.repo}/pull/${item.pr}`}>
                        PR #{item.pr}
                        {item.pr_state && item.pr_state !== 'open' ? ` (${item.pr_state})` : ''}
                    </a>
                )}
                {badges.map((l: string) => (
                    <span key={l} className="label">
                        {l}
                    </span>
                ))}
                {item.assignees && <span>{item.assignees}</span>}
            </div>
        </li>
    );
}

/** A finished item in two lines: its title, then where it is, its PR and when it finished. */
function DoneItem({ item, now }: { item: BoardItem; now: number }) {
    const repo = item.repo ? item.repo.split('/')[1] : null;
    const ref = repo && item.number ? `${repo}#${item.number}` : 'draft';
    const finished = finished_at(item);
    const iso = Number.isFinite(finished) ? new Date(finished).toISOString() : undefined;
    return (
        <li>
            <div className="work-title">
                {item.url ? <a href={item.url}>{item.title}</a> : item.title}
            </div>
            <div className="work-meta-line">
                <span className="num">{ref}</span>
                {item.pr && item.repo && (
                    <>
                        {' · '}
                        <a href={`https://github.com/${item.repo}/pull/${item.pr}`}>PR #{item.pr}</a>
                    </>
                )}
                {' · '}
                <time dateTime={iso}>{relative_time(finished, now)}</time>
            </div>
        </li>
    );
}
