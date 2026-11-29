import { connection, NextResponse } from 'next/server';
import { authorize_url, new_state, STATE_COOKIE, STATE_SECONDS } from '@/lib/auth.mjs';
import { sign_in_config } from '@/lib/session';

/** Start signing in (#38): keep a random `state` in a short-lived cookie, then go to GitHub. */
export async function GET(request: Request) {
    await connection(); // never prerendered: the settings are read per request
    const config = sign_in_config();
    if (!config) return new Response('Sign in is not set up.', { status: 404 });
    const state = new_state();
    const redirect_uri = new URL('/auth/callback', request.url).toString();
    const res = NextResponse.redirect(
        authorize_url({ client_id: config.client_id, state, redirect_uri }),
        302
    );
    res.cookies.set(STATE_COOKIE, state, {
        httpOnly: true,
        secure: true,
        sameSite: 'lax',
        path: '/auth',
        maxAge: STATE_SECONDS
    });
    return res;
}
