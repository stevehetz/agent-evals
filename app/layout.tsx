import type { Metadata } from 'next';
import Link from 'next/link';
import { Nav } from '@/components/nav';
import './globals.css';

export const metadata: Metadata = {
    title: 'agent-evals',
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
                            agent-evals
                        </Link>
                        <Nav />
                        <a className="source" href="https://github.com/stevehetzl/agent-evals">
                            Source
                        </a>
                    </div>
                </header>
                <main>{children}</main>
            </body>
        </html>
    );
}
