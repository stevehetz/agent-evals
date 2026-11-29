import type { Metadata } from 'next';
import { connection } from 'next/server';
import { Suspense } from 'react';
import { PlanChat } from '@/components/plan-chat';
import { bridge_url } from '@/lib/plan-stream.mjs';
import { session, sign_in_config } from '@/lib/session';

export const metadata: Metadata = { title: 'Plan · agent-console' };

/**
 * Plan with Claude (#44): a chat with Claude Code on the owner's Mac mini, through the bridge
 * (bridge/README.md) over Tailscale, on the owner's subscription. Owner only. The browser talks
 * to the bridge directly; this server never does (it can't reach the tailnet).
 */
export default function PlanPage() {
    return (
        <>
            <h1>Plan with Claude</h1>
            <p className="page-note">
                Describe what you want; Claude reads the repo and its open issues, asks what it needs,
                and drafts issues for the agents. It runs on the Mac mini, so this device has to be
                on Tailscale.
            </p>
            <Suspense fallback={<p className="empty">Loading…</p>}>
                <Plan />
            </Suspense>
        </>
    );
}

async function Plan() {
    await connection();
    if (!sign_in_config()) {
        return <div className="card empty">Sign-in isn’t set up, so planning is off.</div>;
    }
    if (!(await session())) {
        return (
            <div className="card empty">
                <a href="/auth/login">Sign in</a> as the owner to plan.
            </div>
        );
    }
    const url = bridge_url(process.env.NEXT_PUBLIC_BRIDGE_URL);
    if (!url) {
        return (
            <div className="card empty">
                The bridge’s address isn’t set (<code>NEXT_PUBLIC_BRIDGE_URL</code>; see bridge/README.md).
            </div>
        );
    }
    return <PlanChat bridge={url} />;
}
