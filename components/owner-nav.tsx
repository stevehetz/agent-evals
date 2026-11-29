import { connection } from 'next/server';
import { Suspense } from 'react';
import { Nav } from '@/components/nav';
import { session, sign_in_config } from '@/lib/session';

/**
 * The nav with the owner's links (#61): reads the session on the server, then renders the
 * client nav. Until it's known, the nav shows without them.
 */
export function OwnerNav() {
    return (
        <Suspense fallback={<Nav />}>
            <SessionNav />
        </Suspense>
    );
}

async function SessionNav() {
    await connection();
    const owner = Boolean(sign_in_config() && (await session()));
    return <Nav owner={owner} />;
}
