import type { Metadata } from 'next';
import Link from 'next/link';
import { connection } from 'next/server';
import { Suspense, type ReactNode } from 'react';
import { Term } from '@/components/term';
import {
    board_summaries,
    DONE_DAYS,
    QUIET_DONE_SHOWN,
    finished_at,
    label_badges,
    labels_of,
    owner_pr_state,
    pr_of,
    relative_time,
    work_groups,
    work_view
} from '@/lib/boards.mjs';
import { AgentToggle } from '@/components/agent-toggle';
import { KeepBoards, type RefreshFailure } from '@/components/keep-boards';
import { LiveRefresh } from '@/components/live-refresh';
import { WorkGroup } from '@/components/work-group';
import { default_open } from '@/lib/work-groups.mjs';
import { boards_error_kind } from '@/lib/boards-fetch.mjs';
import {
    board_items,
    type BoardItem,
    type BoardsRead,
    type LivePipeline,
    type LiveRun
} from '@/lib/data';
import { parse_db_date } from '@/lib/dates.mjs';
import { AGENT_LABEL, can_toggle, has_agent_label } from '@/lib/label-toggle.mjs';
import { session } from '@/lib/session';
import {
    elapsed,
    pipeline_stage,
    runs_for,
    STAGE_BY_AGENT,
    STAGES
} from '@/lib/pipeline-stage.mjs';

export const metadata: Metadata = { title: 'Work · agent-console' };

type Props = PageProps<'/'>;
interface Group {
    key: 'needs_you' | 'in_progress' | 'todo' | 'backlog' | 'done';
    title: string;
    count: number;
    rows: BoardItem[];
    hidden: number;
    page?: { page: number; pages: number; start: number; end: number };
}
interface Badge {
    name: string;
    tone: 'owner' | 'critical' | 'good' | 'muted';
}
interface Stage {
    key: string;
    label: string;
    tone: string;
    detail: string | null;
    run: LiveRun | null;
}
type StageOf = (item: BoardItem) => Stage | null;

function one(v: string | string[] | undefined): string {
    return (Array.isArray(v) ? v[0] : v) || '';
}

/**
 * The Work page's URL for a board (or all of them) and a page of Done (#75). A Done page's link
 * ends in `#done`, so paging keeps the Done group in view.
 */
function work_href(board: number | null, done_page = 1): string {
    const params = new URLSearchParams();
    if (board !== null) params.set('board', String(board));
    if (done_page > 1) params.set('done', String(done_page));
    const q = params.toString();
    return q ? `/?${q}` : '/';
}

/**
 * Every board of the owner in one table (#30, #36): changes are made on GitHub, except the
 * owner's `agent` toggle on open issues (#39).
 */
export default function WorkPage({ searchParams }: Props) {
    return (
        <>
            <h1>Work</h1>
            <p className="page-note">
                Every <Term id="board">board</Term>’s items in one table, by status: what needs
                you, In Progress, Todo (in board order), <Term id="backlog">Backlog</Term> and Done
                (the last {DONE_DAYS} days, or a quiet board’s last {QUIET_DONE_SHOWN}, marked
                older), with
                each one’s <Term id="pipeline_stage">pipeline stage</Term> and the agent runs
                going now. Copied from GitHub every minute, and every 15 s while you watch;
                change things there (signed in, the owner can also toggle an open issue’s{' '}
                <code>agent</code> label here).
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
 * Why the boards couldn't be read just now (#52), as a card, naming the service that failed
 * (#154): the copy in InvokeDB, or GitHub when there was no copy and refreshing it failed.
 */
const BOARDS_ERRORS: Record<string, string> = {
    invokedb: 'Couldn’t read the boards’ copy from InvokeDB just now. Try again in a minute.',
    rate_limit:
        'GitHub is rate-limiting the boards read just now. Reload the page in a few minutes.',
    access: 'GitHub refused to show the boards: GITHUB_READ_TOKEN needs to be a classic token with repo and read:project.',
    error: 'Couldn’t read the boards from GitHub just now. Try again in a minute.'
};

/**
 * The boards, or, when the read failed (#154), a failure the browser shows as a note over the
 * boards already on screen (`KeepBoards`), and as the error card only with nothing to show.
 */
async function Boards({ query }: { query: Awaited<Props['searchParams']> }) {
    let read: BoardsRead;
    try {
        read = await board_items();
    } catch (e) {
        const failure = failure_of(e);
        const kind = failure.kind;
        return (
            <KeepBoards
                failure={failure}
                card={
                    <div className="card empty error-box" role="alert">
                        {BOARDS_ERRORS[kind]}
                    </div>
                }
            />
        );
    }
    return <KeepBoards failure={null}>{await boards_view(read, query)}</KeepBoards>;
}

/** A failed read of the boards, stamped with when it failed (#154). */
function failure_of(error: unknown): RefreshFailure {
    return { failed_at: Date.now(), kind: boards_error_kind(error) };
}

async function boards_view(read: BoardsRead, query: Awaited<Props['searchParams']>) {
    if (!read.ok) {
        return (
            <div className="card empty">
                {read.reason === 'syncing'
                    ? 'The boards are being read from GitHub for the first time. Reload in a few seconds.'
                    : 'Work shows a copy of the boards kept in InvokeDB, and nothing can fill it here: GITHUB_READ_TOKEN (a classic token with repo and read:project) and INVOKEDB_BOARDS_KEY (read-write on board_items and board_sync) need to be in Vercel’s env vars.'}
            </div>
        );
    }
    const rows = read.rows;
    const wanted = Number(one(query.board));
    // The live runs and open PRs come from the same copy (#81): no GitHub call on a load
    const live = read.live;
    // Needs you (#65): a PR waiting on the owner shows where it stands instead of its stage,
    // ready to merge first (by its live CI and mergeable state, #175)
    const owner_of = owner_states(live);
    const all = work_view(rows, { owner_state: owner_of });
    const now = all.now;
    const board = all.all_boards.some(b => b.board === wanted) ? wanted : null;
    const view = board === null ? all : work_view(rows, { now, board, owner_state: owner_of });
    const groups = work_groups(view, { done_page: one(query.done) }) as Group[];
    const summaries = board_summaries(all);
    // (#39) The signed-in owner can toggle `agent` on open issues; nobody else sees a toggle
    const can_write = (await session()) !== null;
    const stage_of = stages(rows, live);
    const needs_stage_of: StageOf = item => owner_of(item) ?? stage_of(item);

    if (!all.all_boards.length) {
        return (
            <>
                <LiveRefresh fetched_at={read.fetched_at} />
                <div className="card empty">No boards with items yet.</div>
            </>
        );
    }

    return (
        <>
            <LiveRefresh fetched_at={read.fetched_at} />
            <div className="controls">
                <nav className="seg wrap" aria-label="Boards">
                    <Link
                        href={work_href(null)}
                        aria-current={board === null ? 'true' : undefined}
                    >
                        All
                    </Link>
                    {all.all_boards.map(b => (
                        <Link
                            key={b.board}
                            href={work_href(b.board)}
                            aria-current={board === b.board ? 'true' : undefined}
                        >
                            {b.title}
                        </Link>
                    ))}
                </nav>
            </div>
            {live.failed.length > 0 && (
                <p className="live-note muted">
                    Couldn’t read {live.failed.join(', ')} from GitHub just now: its stages come
                    from the labels.
                </p>
            )}
            <RunningNow runs={live.runs} rows={rows} now={now} />
            <p className="work-summary">
                <span className="muted">Todo · In Progress · Backlog · Done:</span>
                {summaries.map(s => (
                    <Link
                        key={s.board}
                        href={work_href(s.board)}
                        aria-current={board === s.board ? 'true' : undefined}
                    >
                        {s.title}{' '}
                        <span className="num">
                            {s.todo} · {s.in_progress} · {s.backlog} · {s.done}
                        </span>
                    </Link>
                ))}
            </p>

            {groups.map(g => (
                <WorkGroup
                    key={g.key}
                    group={g.key}
                    // Done is closed by default (#144) but open on its later pages, so a pager
                    // link lands on it open
                    default_open={
                        g.key === 'done' && (g.page?.page ?? 1) > 1 ? true : default_open(g.key)
                    }
                    summary={
                        <h2>
                            {g.key === 'needs_you' || g.key === 'backlog' ? (
                                <Term id={g.key}>{g.title}</Term>
                            ) : (
                                g.title
                            )}{' '}
                            <span className="muted num">{g.count}</span>
                        </h2>
                    }
                >
                    {g.rows.length ? (
                        <WorkTable
                            rows={g.rows}
                            done={g.key === 'done'}
                            now={now}
                            stage_of={g.key === 'needs_you' ? needs_stage_of : stage_of}
                            can_write={can_write}
                        />
                    ) : (
                        <p className="muted">
                            {g.key === 'needs_you' ? 'Nothing waiting on you.' : 'None'}
                        </p>
                    )}
                    {g.key === 'done' && g.page && g.page.pages > 1 && (
                        <Pager page={g.page} count={g.count} board={board} />
                    )}
                </WorkGroup>
            ))}
        </>
    );
}

/**
 * Each row's stage (#50): its labels (an open PR's live ones), its linked PR (live, else its
 * own board row), that PR's CI and the runs in progress naming it.
 */
function stages(rows: BoardItem[], live: LivePipeline): StageOf {
    const ref = (repo: string | null, n: number | null) => `${repo}#${n}`;
    const pr_rows = new Map<string, BoardItem>();
    for (const r of rows) if (r.kind === 'pr' && r.repo && r.number) pr_rows.set(ref(r.repo, r.number), r);
    return item => {
        const open_prs = (item.repo && live.prs[item.repo]) || {};
        const own = item.kind === 'pr' && item.number ? open_prs[item.number] : undefined;
        const labels = own ? own.labels : labels_of(item);
        let pr = null;
        let ci = own?.ci ?? null;
        if (item.kind === 'issue' && item.pr) {
            const fresh = open_prs[item.pr];
            const row = pr_rows.get(ref(item.repo, item.pr));
            pr = {
                number: Number(item.pr),
                state: fresh ? 'open' : item.pr_state || 'open',
                labels: fresh ? fresh.labels : row ? labels_of(row) : []
            };
            ci = fresh?.ci ?? null;
        }
        const runs = runs_for(item, live.runs) as LiveRun[];
        const at = { kind: item.kind, state: item.state, labels };
        return pipeline_stage(at, { pr, ci, runs }) as Stage | null;
    };
}

/**
 * Where each PR waiting on the owner stands (#65): Ready to merge, In review, Changes requested,
 * Checks failing or Conflicts (#175), from its live labels, CI and mergeable state (else its
 * row's labels); null for other rows.
 */
function owner_states(live: LivePipeline): StageOf {
    return item => {
        const fresh = item.repo && item.number ? live.prs[item.repo]?.[item.number] : undefined;
        const state = owner_pr_state(item, {
            labels: fresh?.labels ?? null,
            ci: fresh?.ci ?? null,
            mergeable: fresh?.mergeable ?? null
        });
        return state ? { ...state, detail: null, run: null } : null;
    };
}

/** Every agent run in progress or queued, across the repos (#50); hidden when none is. */
function RunningNow({ runs, rows, now }: { runs: LiveRun[]; rows: BoardItem[]; now: number }) {
    if (!runs.length) return null;
    const title = (repo: string, n: number | null) =>
        n ? rows.find(r => r.repo === repo && r.number === n)?.title : undefined;
    return (
        <section className="card running-now" aria-label="Running now">
            <h2>
                Running now <span className="muted num">{runs.length}</span>
            </h2>
            <ul>
                {runs.map(r => {
                    const stage = STAGES[STAGE_BY_AGENT[r.agent as keyof typeof STAGE_BY_AGENT] as keyof typeof STAGES];
                    const n = r.pr ?? r.issue;
                    const url = r.pr
                        ? `https://github.com/${r.repo}/pull/${r.pr}`
                        : `https://github.com/${r.repo}/issues/${r.issue}`;
                    const what = title(r.repo, r.pr) || title(r.repo, r.issue);
                    const since = r.status === 'queued' ? 'queued' : elapsed(r.started_at, now);
                    return (
                        <li key={r.id}>
                            <a href={r.url} className="label tone-running" title="The run on GitHub">
                                <span className="dot" aria-hidden="true" />
                                {stage?.label ?? r.agent}
                                {since && ` · ${since}`}
                            </a>
                            <span className="muted">{r.repo.split('/')[1]}</span>
                            {n ? (
                                <a href={url} className="num">
                                    #{n}
                                </a>
                            ) : (
                                <span className="muted">({r.agent}, no issue named)</span>
                            )}
                            {what && <span>{what}</span>}
                        </li>
                    );
                })}
            </ul>
        </section>
    );
}

/** One group's rows: Title, Project, Pipeline, Labels, PR and Updated (Closed, for Done). */
function WorkTable({
    rows,
    done,
    now,
    stage_of,
    can_write
}: {
    rows: BoardItem[];
    done: boolean;
    now: number;
    stage_of: StageOf;
    can_write: boolean;
}) {
    return (
        <table className="work-table">
            <thead>
                <tr>
                    <th className="c-title">Title</th>
                    <th className="c-project">Project</th>
                    <th className="c-stage wide">
                        <Term id="pipeline_stage">Pipeline</Term>
                    </th>
                    <th className="c-labels wide">Labels</th>
                    <th className="c-pr wide">PR</th>
                    <th className="c-updated wide">{done ? 'Closed' : 'Updated'}</th>
                </tr>
            </thead>
            <tbody>
                {rows.map(item => (
                    <Row
                        key={item.item_id}
                        item={item}
                        done={done}
                        now={now}
                        stage={stage_of(item)}
                        can_write={can_write}
                    />
                ))}
            </tbody>
        </table>
    );
}

function Row({
    item,
    done,
    now,
    stage,
    can_write
}: {
    item: BoardItem;
    done: boolean;
    now: number;
    stage: Stage | null;
    can_write: boolean;
}) {
    const ref = item.repo && item.number ? `${item.repo.split('/')[1]}#${item.number}` : 'draft';
    // (#39) With the toggle, the `agent` label is the toggle itself
    const toggle =
        can_write && can_toggle(item) && item.repo ? (
            <AgentToggle repo={item.repo} number={Number(item.number)} has={has_agent_label(item)} />
        ) : null;
    const all_badges = label_badges(item) as Badge[];
    const badges = toggle ? all_badges.filter(b => b.name !== AGENT_LABEL) : all_badges;
    const pr = pr_of(item);
    const when = done ? finished_at(item) : parse_db_date(item.updated_at);
    const iso = Number.isFinite(when) ? new Date(when).toISOString() : undefined;
    const labels = badges.length || toggle ? <Labels badges={badges} toggle={toggle} /> : null;
    const pr_link = pr ? <PrLink pr={pr} /> : null;
    const badge = stage ? <StageBadge stage={stage} now={now} /> : null;
    return (
        <tr>
            <td className="c-title">
                <div className="work-title">
                    {item.url ? <a href={item.url}>{item.title}</a> : item.title}{' '}
                    <span className="work-ref num">{ref}</span>
                </div>
                {(labels || pr_link || badge) && (
                    <div className="work-sub">
                        {badge}
                        {labels}
                        {pr_link}
                    </div>
                )}
            </td>
            <td className="c-project">
                {item.board_title || <span className="muted">{item.repo}</span>}
            </td>
            <td className="c-stage wide">{badge}</td>
            <td className="c-labels wide">{labels}</td>
            <td className="c-pr wide">{pr_link}</td>
            <td className="c-updated wide muted">
                <time dateTime={iso}>{relative_time(when, now)}</time>
                {done && item.older && (
                    <span
                        className="flag"
                        title={`Its board has nothing done in the last ${DONE_DAYS} days, so it shows its last done items`}
                    >
                        older
                    </span>
                )}
            </td>
        </tr>
    );
}

/** Done's pages (#75): Newer and Older around "11–20 of 47"; each link keeps Done in view. */
function Pager({
    page,
    count,
    board
}: {
    page: NonNullable<Group['page']>;
    count: number;
    board: number | null;
}) {
    const link = (n: number, label: string, rel: 'prev' | 'next') => (
        <Link href={`${work_href(board, n)}#done`} rel={rel} scroll={false} className="pager-link">
            {label}
        </Link>
    );
    const off = (label: string) => (
        <span className="pager-link" aria-disabled="true">
            {label}
        </span>
    );
    return (
        <nav className="pager" aria-label="Done pages">
            {page.page > 1 ? link(page.page - 1, '‹ Newer', 'prev') : off('‹ Newer')}
            <span className="pager-where muted num">
                {page.start + 1}–{page.end} of {count}
            </span>
            {page.page < page.pages ? link(page.page + 1, 'Older ›', 'next') : off('Older ›')}
        </nav>
    );
}

/**
 * A stage as a badge; while a run is going, linked to it with how long it has run. Its reason
 * ("PR #436 needs your review") goes on its own line under the badge, where it can wrap (#73).
 */
function StageBadge({ stage, now }: { stage: Stage; now: number }) {
    const run = stage.run;
    const since = run ? (run.status === 'queued' ? 'queued' : elapsed(run.started_at, now)) : null;
    const cls = `label tone-${stage.tone}`;
    const text = (
        <>
            {stage.tone !== 'muted' && <span className="dot" aria-hidden="true" />}
            {stage.label}
            {since && ` · ${since}`}
        </>
    );
    const badge = run ? (
        <a href={run.url} className={cls} title="The run on GitHub">
            {text}
        </a>
    ) : (
        <span className={cls}>{text}</span>
    );
    if (!stage.detail) return badge;
    return (
        <span className="stage">
            {badge}
            <span className="stage-detail">{stage.detail}</span>
        </span>
    );
}

/** Labels by meaning, always with their word: a dot for the owner's and the review's. */
function Labels({ badges, toggle = null }: { badges: Badge[]; toggle?: ReactNode }) {
    return (
        <span className="work-labels">
            {badges.map(b => (
                <span key={b.name} className={`label tone-${b.tone}`}>
                    {b.tone !== 'muted' && <span className="dot" aria-hidden="true" />}
                    {b.name}
                </span>
            ))}
            {toggle}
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
