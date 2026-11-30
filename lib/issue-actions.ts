'use server';

// The Server Action behind the Agent panel's Create (#45). It checks the session itself (never
// the header or the browser), takes the repo only if it's on one of the boards (InvokeDB's
// copy), and files the issue with the owner's token, which never leaves the server.
import { board_repo_rows } from '@/lib/data';
import { board_repos, check_draft, file_issue } from '@/lib/issue-create.mjs';
import { session } from '@/lib/session';

export interface DraftToCreate {
    repo: string | null;
    title: string;
    body: string;
    labels: string[];
    agent: boolean;
}

export type CreateResult =
    | { ok: true; repo: string; number: number; url: string; existing: boolean }
    | { ok: false; error: string };

export async function create_issue(draft: DraftToCreate): Promise<CreateResult> {
    const who = await session();
    if (!who) return check_draft(draft, { session: null, repos: new Map() }) as CreateResult;
    let repos: Map<string, string>;
    try {
        repos = board_repos(await board_repo_rows());
    } catch {
        return { ok: false, error: 'Couldn’t read the boards to check the repo. Try again.' };
    }
    const checked = check_draft(draft, { session: who, repos });
    if (!checked.ok || !checked.issue) return { ok: false, error: checked.error || 'Not allowed.' };
    return (await file_issue({ issue: checked.issue, session: who })) as CreateResult;
}
