import { connection } from 'next/server';
import { Suspense } from 'react';
import { session, sign_in_config } from '@/lib/session';

/**
 * The header's sign-in (#38): "Sign in" for everyone, the login and "Sign out" for the owner.
 * Nothing at all when sign-in isn't set up. Only the login is rendered, never the token.
 */
export function Account() {
    return (
        <Suspense fallback={null}>
            <CurrentAccount />
        </Suspense>
    );
}

async function CurrentAccount() {
    await connection();
    if (!sign_in_config()) return null;
    const who = await session();
    if (!who) {
        return (
            // A route handler, not a page: a plain link, so it isn't prefetched
            <a className="account" href="/auth/login">
                Sign in
            </a>
        );
    }
    return (
        <form className="account" method="post" action="/auth/logout">
            {/* Plan with Claude (#44) is the owner's, so its link is here, not in the nav */}
            <a href="/plan">Plan</a>
            <span className="account-login">{who.login}</span>
            <button type="submit" className="link-button">
                Sign out
            </button>
        </form>
    );
}
