import Link from 'next/link';
import { connection } from 'next/server';
import { Suspense } from 'react';
import { ProjectTabs } from '@/components/project-tabs';
import { project as get_project } from '@/lib/data';
import { project_path, repo_url } from '@/lib/format';

type Props = LayoutProps<'/p/[project]'>;

/** Every project page sits under its header: Projects / name, the repo, and its tabs. */
export default function ProjectLayout({ children, params }: Props) {
    return (
        <>
            <Suspense fallback={<HeaderShell />}>
                <ProjectHeader params={params} />
            </Suspense>
            {children}
        </>
    );
}

async function ProjectHeader({ params }: { params: Props['params'] }) {
    await connection();
    const { project: slug } = await params;
    const p = await get_project(slug);
    // An unknown project: the page itself answers not found
    if (!p) return null;
    return (
        <header className="project-header">
            <div className="crumbs">
                <Link href="/">Projects</Link> /
            </div>
            <h1>{p.name}</h1>
            <p className="sub">
                {p.description ? `${p.description} ` : ''}
                <a href={repo_url(p.repo)}>{p.repo}</a>
            </p>
            <ProjectTabs base={project_path(p.project)} />
        </header>
    );
}

function HeaderShell() {
    return (
        <header className="project-header">
            <div className="crumbs">
                <Link href="/">Projects</Link> /
            </div>
            <h1>&nbsp;</h1>
            <p className="sub">&nbsp;</p>
        </header>
    );
}
