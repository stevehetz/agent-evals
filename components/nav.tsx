'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Suspense } from 'react';

/**
 * Projects, and inside a project (/p/<slug>/…) its Overview and Runs, with the current page
 * marked. `Suspense` shows the plain nav until the path is known.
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
    const m = /^\/p\/([^/]+)/.exec(path);
    const slug = m ? decodeURIComponent(m[1]) : null;
    const base = slug ? `/p/${encodeURIComponent(slug)}` : null;
    const links = [{ href: '/', label: 'Projects', on: path === '/' }];
    if (base) {
        links.push(
            { href: base, label: slug!, on: path === base },
            { href: `${base}/runs`, label: 'Runs', on: path.startsWith(`${base}/runs`) }
        );
    }
    return (
        <nav className="nav">
            {links.map(l => (
                <Link key={l.href} href={l.href} aria-current={l.on ? 'page' : undefined}>
                    {l.label}
                </Link>
            ))}
        </nav>
    );
}
