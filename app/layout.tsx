import type { Metadata } from 'next';
import Link from 'next/link';
import { Account } from '@/components/account';
import { Nav } from '@/components/nav';
import { NavAdmin } from '@/components/nav-admin';
import './globals.css';

export const metadata: Metadata = {
    title: 'agent-console',
    description:
        'Tracing and evaluation of the AI agents that build InvokeDB, with the data stored in InvokeDB.'
};

export default function RootLayout({ children }: LayoutProps<'/'>) {
    return (
        <html lang="en">
            <body>
                <header className="top">
                    <div className="top-inner">
                        <Link href="/" className="brand">
                            {/* The favicon's >_ mark (app/icon.svg) in the theme's colours, so it shows on either header */}
                            <svg className="brand-mark" viewBox="0 0 32 32" aria-hidden="true">
                                <rect width="32" height="32" rx="7" fill="var(--ink)" />
                                <path
                                    d="M8.5 9.5 15 16l-6.5 6.5"
                                    fill="none"
                                    stroke="var(--surface)"
                                    strokeWidth="3.2"
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                />
                                <rect x="16.5" y="20.4" width="8.5" height="3.2" rx="1.6" fill="var(--accent)" />
                            </svg>
                            agent-console
                        </Link>
                        <Nav admin={<NavAdmin />} />
                        <Account />
                    </div>
                </header>
                <main>{children}</main>
            </body>
        </html>
    );
}
