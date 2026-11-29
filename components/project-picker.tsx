'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { current_project, picker_href } from '@/lib/evals-nav.mjs';

export interface PickerProject {
    project: string;
    name: string;
    repo: string;
}

/**
 * The Evals pages' project menu (#49): "Project: All ▾", then All and each project (name and
 * repo). A choice keeps the current tab (InvokeDB's Runs → dash's Runs); All goes to /evals.
 * A `<details>` of links: it works by keyboard (Enter opens it, Tab walks the links) and
 * without JavaScript. Keyed by the path, so it closes after a choice.
 */
export function ProjectPicker({ projects }: { projects: PickerProject[] }) {
    const path = usePathname();
    const slug = current_project(path);
    const current = projects.find(p => p.project === slug);
    return <Menu key={path} path={path} projects={projects} current={current?.project ?? null} />;
}

function Menu({
    path,
    projects,
    current
}: {
    path: string;
    projects: PickerProject[];
    current: string | null;
}) {
    const label = projects.find(p => p.project === current)?.name ?? 'All';
    return (
        <details className="picker">
            <summary>
                <span className="muted">Project:</span> {label}
            </summary>
            <ul className="picker-menu" aria-label="Projects">
                <li>
                    <Link
                        href={picker_href(path, null)}
                        aria-current={current === null ? 'page' : undefined}
                    >
                        All
                    </Link>
                </li>
                {projects.map(p => (
                    <li key={p.project}>
                        <Link
                            href={picker_href(path, p.project)}
                            aria-current={current === p.project ? 'page' : undefined}
                        >
                            {p.name} <span className="muted">{p.repo}</span>
                        </Link>
                    </li>
                ))}
            </ul>
        </details>
    );
}

/** The menu's look until the projects are read: the summary alone. */
export function PickerShell() {
    return (
        <div className="picker">
            <span className="picker-summary">
                <span className="muted">Project:</span> All
            </span>
        </div>
    );
}
