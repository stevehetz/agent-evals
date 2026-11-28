'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Suspense } from 'react';

const LINKS = [
    { href: '/', label: 'Overview' },
    { href: '/runs', label: 'Runs' }
];

/** The nav with the current page marked; `Suspense` shows it unmarked until the path is known. */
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
            {LINKS.map(l => {
                const on = path && (l.href === '/' ? path === '/' : path.startsWith(l.href));
                return (
                    <Link key={l.href} href={l.href} aria-current={on ? 'page' : undefined}>
                        {l.label}
                    </Link>
                );
            })}
        </nav>
    );
}
