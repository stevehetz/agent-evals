'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Suspense } from 'react';

/**
 * The top nav: Projects, Work (every board, #30), and How to read this (/about). A project's own pages have their tabs in its header
 * (app/p/[project]/layout.tsx). `Suspense` shows the link unmarked until the path is known.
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
    return (
        <nav className="nav">
            <Link href="/" aria-current={path === '/' ? 'page' : undefined}>
                Projects
            </Link>
            <Link href="/work" aria-current={path === '/work' ? 'page' : undefined}>
                Work
            </Link>
            <Link href="/about" aria-current={path === '/about' ? 'page' : undefined}>
                How to read this
            </Link>
        </nav>
    );
}
