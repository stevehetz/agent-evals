import { cookies } from 'next/headers';
import { connection, NextResponse } from 'next/server';
import {
    is_owner,
    seal_session,
    SESSION_COOKIE,
    SESSION_SECONDS,
    STATE_COOKIE,
    state_ok
} from '@/lib/auth.mjs';
import { sign_in_config } from '@/lib/session';

/**
 * GitHub sends the browser back here (#38). Check `state`, trade the code for a token, read who
 * it is, and only for the owner set the encrypted session cookie. Anyone else gets no session.
 * Nothing here logs the code or the token.
 */
export async function GET(request: Request) {
    await connection(); // never prerendered: the settings are read per request
    const config = sign_in_config();
    if (!config) return new Response('Sign in is not set up.', { status: 404 });
    const url = new URL(request.url);
    const expected = (await cookies()).get(STATE_COOKIE)?.value;
    // Back to Work (the home page), the state cookie spent either way
    const back = (signin?: 'denied' | 'failed') => {
        const res = NextResponse.redirect(
            new URL(signin ? `/?signin=${signin}` : '/', url),
            303
        );
        res.cookies.delete({ name: STATE_COOKIE, path: '/auth' });
        return res;
    };

    const code = url.searchParams.get('code');
    if (!code || !state_ok(expected, url.searchParams.get('state'))) return back('failed');

    const token = await exchange_code(code, config, new URL('/auth/callback', url).toString());
    if (!token) return back('failed');
    const login = await github_login(token);
    if (!login) return back('failed');
    if (!is_owner(login, config.owner)) return back('denied');

    const res = back();
    res.cookies.set(SESSION_COOKIE, await seal_session({ login, token }, config.secret), {
        httpOnly: true,
        secure: true,
        sameSite: 'lax',
        path: '/',
        maxAge: SESSION_SECONDS
    });
    return res;
}

/** The access token for an OAuth code, or null. */
async function exchange_code(
    code: string,
    config: { client_id: string; client_secret: string },
    redirect_uri: string
): Promise<string | null> {
    try {
        const res = await fetch('https://github.com/login/oauth/access_token', {
            method: 'POST',
            headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
            body: JSON.stringify({
                client_id: config.client_id,
                client_secret: config.client_secret,
                code,
                redirect_uri
            }),
            cache: 'no-store'
        });
        if (!res.ok) return null;
        const data = (await res.json()) as { access_token?: unknown };
        return typeof data.access_token === 'string' && data.access_token
            ? data.access_token
            : null;
    } catch {
        return null;
    }
}

/** The GitHub login the token belongs to, or null. */
async function github_login(token: string): Promise<string | null> {
    try {
        const res = await fetch('https://api.github.com/user', {
            headers: {
                Accept: 'application/vnd.github+json',
                Authorization: `Bearer ${token}`,
                'User-Agent': 'agent-console',
                'X-GitHub-Api-Version': '2022-11-28'
            },
            cache: 'no-store'
        });
        if (!res.ok) return null;
        const data = (await res.json()) as { login?: unknown };
        return typeof data.login === 'string' ? data.login : null;
    } catch {
        return null;
    }
}
