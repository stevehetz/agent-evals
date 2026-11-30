'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Suspense, type ReactNode } from 'react';

/**
 * The top nav (#49): Work (the home page, every board, #30), Evals (every project and each
 * one's pages, under /evals) and About (/about), then `admin`: for the signed-in owner only,
 * the Admin link (#112, from `components/nav-admin.tsx`, a server slot, so this never learns
 * who is signed in). A project's own pages have their tabs in its header
 * (app/evals/[project]/layout.tsx). `Suspense` shows the links unmarked until the path is known.
 */
export function Nav({ admin }: { admin?: ReactNode }) {
    return (
        <nav className="nav">
            <Suspense fallback={<Links path="" />}>
                <CurrentLinks />
            </Suspense>
            {admin}
        </nav>
    );
}

function CurrentLinks() {
    return <Links path={usePathname()} />;
}

function Links({ path }: { path: string }) {
    const evals = path === '/evals' || path.startsWith('/evals/');
    return (
        <>
            <Link href="/" aria-current={path === '/' ? 'page' : undefined}>
                Work
            </Link>
            <Link href="/evals" aria-current={evals ? 'page' : undefined}>
                Evals
            </Link>
            <Link href="/about" aria-current={path === '/about' ? 'page' : undefined}>
                About
            </Link>
        </>
    );
}

/** The nav's Admin link (#112), marked current on /admin; rendered only for the owner. */
export function AdminLink() {
    return (
        <Suspense fallback={<AdminAnchor path="" />}>
            <CurrentAdmin />
        </Suspense>
    );
}

function CurrentAdmin() {
    return <AdminAnchor path={usePathname()} />;
}

function AdminAnchor({ path }: { path: string }) {
    return (
        <Link href="/admin" aria-current={path === '/admin' ? 'page' : undefined}>
            Admin
        </Link>
    );
}
