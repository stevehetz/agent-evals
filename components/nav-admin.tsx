import { connection } from 'next/server';
import { Suspense } from 'react';
import { AdminLink } from '@/components/nav';
import { session, sign_in_config } from '@/lib/session';

/**
 * The nav's Admin slot (#112): the Admin link for the signed-in owner, nothing for anyone
 * else or when sign-in isn't set up. Only a link goes to the client, never the session.
 * /admin checks `session()` itself; this only hides the link.
 */
export function NavAdmin() {
    return (
        <Suspense fallback={null}>
            <CurrentNavAdmin />
        </Suspense>
    );
}

async function CurrentNavAdmin() {
    await connection();
    if (!sign_in_config()) return null;
    return (await session()) ? <AdminLink /> : null;
}
