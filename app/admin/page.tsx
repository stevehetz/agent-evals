import type { Metadata } from 'next';
import { connection } from 'next/server';
import { Suspense, type ReactNode } from 'react';
import { BridgeHealth } from '@/components/bridge-health';
import { StatusBadge } from '@/components/status-badge';
import { admin_health, COLLECT_WORKFLOW, STATUS_BADGES } from '@/lib/admin-health.mjs';
import { relative_time } from '@/lib/boards.mjs';
import { board_sync_row, judge_costs } from '@/lib/data';
import { money } from '@/lib/format';
import { collect_runs } from '@/lib/github-live';
import { bridge_url } from '@/lib/plan-stream.mjs';
import { session } from '@/lib/session';

export const metadata: Metadata = { title: 'Admin · agent-console' };

/** This repo, whose Collect workflow fills InvokeDB every hour. */
const CONSOLE_REPO = 'stevehetzl/agent-console';

type Status = keyof typeof STATUS_BADGES;

/**
 * Admin (#79): the health of the parts that keep the console running, for the owner only.
 * Read-only: each part is judged by what it leaves behind (lib/admin-health.mjs).
 */
export default function AdminPage() {
    return (
        <>
            <h1>Admin</h1>
            <p className="page-note">
                Whether each part that keeps the console running is alive: the Mac mini’s
                pinger and bridge, the copy of the boards, the hourly collect and the judges.
            </p>
            <Suspense fallback={<p className="empty">Checking…</p>}>
                <Health />
            </Suspense>
        </>
    );
}

/** A time as "3 min ago", with the exact time (UTC) on hover; "never" without one. */
function Ago({ at, now }: { at: number | null; now: number }) {
    if (!at) return <span className="muted">never</span>;
    const iso = new Date(at).toISOString();
    return (
        <time dateTime={iso} title={iso}>
            {relative_time(at, now)}
        </time>
    );
}

function Row({ name, status, children }: { name: string; status: Status; children: ReactNode }) {
    return (
        <tr>
            <th scope="row">{name}</th>
            <td>
                <StatusBadge status={status} />
            </td>
            <td>{children}</td>
        </tr>
    );
}

function Unread({ what }: { what: string }) {
    return <span className="muted">Couldn’t read {what} just now.</span>;
}

async function Health() {
    await connection();
    const who = await session();
    if (!who) {
        return <div className="card empty">Only the owner can see this page. Sign in first.</div>;
    }
    const [sync, judged, collect] = await Promise.allSettled([
        board_sync_row(),
        judge_costs(),
        collect_runs(CONSOLE_REPO, COLLECT_WORKFLOW)
    ]);
    const value = <T,>(r: PromiseSettledResult<T>) => (r.status === 'fulfilled' ? r.value : null);
    const {
        now,
        pinger,
        copy,
        judges,
        collect: runs
    } = admin_health({
        sync: sync.status === 'fulfilled' ? sync.value : undefined,
        judged: value(judged),
        collect: value(collect)
    });
    const bridge = bridge_url(process.env.NEXT_PUBLIC_BRIDGE_URL);

    return (
        <div className="card">
            <table className="health-table">
                <thead>
                    <tr>
                        <th>Part</th>
                        <th>Status</th>
                        <th>Details</th>
                    </tr>
                </thead>
                <tbody>
                    <Row name="Mac mini pinger" status={pinger?.status ?? 'unknown'}>
                        {pinger ? (
                            <>
                                Last called <Ago at={pinger.at} now={now} />.{' '}
                                <span className="muted">
                                    It calls every minute (pm2 <code>console-pinger</code>); OK
                                    within 2 min.
                                </span>
                            </>
                        ) : (
                            <Unread what="board_sync from InvokeDB" />
                        )}
                    </Row>
                    <Row name="Boards copy" status={copy?.status ?? 'unknown'}>
                        {copy ? (
                            <>
                                Read from GitHub <Ago at={copy.at} now={now} />,{' '}
                                <span className="num">{copy.rows}</span> rows.
                                {copy.error && (
                                    <>
                                        {' '}
                                        Last error: <code className="health-error">{copy.error}</code>
                                    </>
                                )}
                            </>
                        ) : (
                            <Unread what="board_sync from InvokeDB" />
                        )}
                    </Row>
                    <tr>
                        <th scope="row">Bridge</th>
                        {bridge ? (
                            <BridgeHealth bridge={bridge} />
                        ) : (
                            <>
                                <td>
                                    <StatusBadge status="unknown" />
                                </td>
                                <td className="muted">
                                    NEXT_PUBLIC_BRIDGE_URL isn’t set, so there’s no bridge to ask.
                                </td>
                            </>
                        )}
                    </tr>
                    <Row name="Hourly collect" status={runs?.status ?? 'unknown'}>
                        {runs ? (
                            <>
                                {runs.url ? (
                                    <>
                                        Last run <Ago at={runs.at} now={now} />:{' '}
                                        <a href={runs.url}>{runs.conclusion}</a>.
                                    </>
                                ) : null}
                                {runs.note && <> {runs.note}</>}
                                {runs.status !== 'ok' && runs.url && (
                                    <>
                                        {' '}
                                        Last success <Ago at={runs.last_ok_at} now={now} />.
                                    </>
                                )}
                                {runs.running && (
                                    <>
                                        {' '}
                                        <a href={runs.running.url}>One is running</a> (started{' '}
                                        <Ago at={runs.running.since} now={now} />).
                                    </>
                                )}
                            </>
                        ) : (
                            <Unread what={`the ${COLLECT_WORKFLOW} runs from GitHub`} />
                        )}
                    </Row>
                    <Row name="Judges" status={judges?.status ?? 'unknown'}>
                        {judges ? (
                            <>
                                Last judged <Ago at={judges.at} now={now} />. This month (UTC):{' '}
                                <span className="num">{money(judges.month_usd, 3)}</span> of the{' '}
                                <span className="num">{money(judges.cap_usd, 0)}</span> cap,{' '}
                                <span className="num">{judges.month_count}</span> judgments.
                            </>
                        ) : (
                            <Unread what="eval_results from InvokeDB" />
                        )}
                    </Row>
                </tbody>
            </table>
        </div>
    );
}
