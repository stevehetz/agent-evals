import type { Metadata } from 'next';
import Link from 'next/link';
import { Account } from '@/components/account';
import { OwnerNav } from '@/components/owner-nav';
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
                            agent-console
                        </Link>
                        <OwnerNav />
                        <a className="source" href="https://github.com/stevehetzl/agent-console">
                            Source
                        </a>
                        <Account />
                    </div>
                </header>
                <main>{children}</main>
            </body>
        </html>
    );
}
