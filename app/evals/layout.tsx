import { connection } from 'next/server';
import { Suspense } from 'react';
import { PickerShell, ProjectPicker } from '@/components/project-picker';
import { projects } from '@/lib/data';

/** Every Evals page (#49) opens with the project picker: All, or one project's same tab. */
export default function EvalsLayout({ children }: LayoutProps<'/evals'>) {
    return (
        <>
            <div className="evals-bar">
                <Suspense fallback={<PickerShell />}>
                    <Picker />
                </Suspense>
            </div>
            {children}
        </>
    );
}

async function Picker() {
    await connection();
    let list: { project: string; name: string; repo: string }[];
    try {
        list = (await projects()).map(p => ({ project: p.project, name: p.name, repo: p.repo }));
    } catch {
        // The page below says what went wrong; the picker still offers All
        list = [];
    }
    return <ProjectPicker projects={list} />;
}
