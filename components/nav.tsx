'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Suspense } from 'react';

/**
 * The top nav (#49): Work (the home page, every board, #30), Evals (every project and each
 * one's pages, under /evals) and How to read this (/about). A project's own pages have their
 * tabs in its header (app/evals/[project]/layout.tsx). `Suspense` shows the links unmarked
 * until the path is known.
 */
export function Nav() {
    return (
        <Suspense fallback={<Links path="" />}>
            <CurrentLinks />
        </Suspense>
    );
}

function CurrentLinks() {
    return <Links path={usePathname()} />;
}

function Links({ path }: { path: string }) {
    const evals = path === '/evals' || path.startsWith('/evals/');
    return (
        <nav className="nav">
            <Link href="/" aria-current={path === '/' ? 'page' : undefined}>
                Work
            </Link>
            <Link href="/evals" aria-current={evals ? 'page' : undefined}>
                Evals
            </Link>
            <Link href="/about" aria-current={path === '/about' ? 'page' : undefined}>
                How to read this
            </Link>
        </nav>
    );
}
