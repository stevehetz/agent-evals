'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Suspense } from 'react';

/**
 * The top nav (#49): Work (the home page, every board, #30), Evals (every project and each
 * one's pages, under /evals), Plan (#44, only for the signed-in owner, #61) and About (/about).
 * A project's own pages have their tabs in its header (app/evals/[project]/layout.tsx).
 * `Suspense` shows the links unmarked until the path is known. `owner` comes from the server
 * (components/owner-nav.tsx); it only decides whether the Plan link shows, never access.
 */
export function Nav({ owner = false }: { owner?: boolean }) {
    return (
        <Suspense fallback={<Links path="" owner={owner} />}>
            <CurrentLinks owner={owner} />
        </Suspense>
    );
}

function CurrentLinks({ owner }: { owner: boolean }) {
    return <Links path={usePathname()} owner={owner} />;
}

function Links({ path, owner }: { path: string; owner: boolean }) {
    const evals = path === '/evals' || path.startsWith('/evals/');
    return (
        <nav className="nav">
            <Link href="/" aria-current={path === '/' ? 'page' : undefined}>
                Work
            </Link>
            <Link href="/evals" aria-current={evals ? 'page' : undefined}>
                Evals
            </Link>
            {owner && (
                <Link href="/plan" aria-current={path === '/plan' ? 'page' : undefined}>
                    Plan
                </Link>
            )}
            <Link href="/about" aria-current={path === '/about' ? 'page' : undefined}>
                About
            </Link>
        </nav>
    );
}
