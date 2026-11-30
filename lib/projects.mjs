// Pure rules for projects (#11): one GitHub repo whose agents are Claude Code in GitHub
// Actions. A `projects` row (lib/schema.mjs) becomes the settings the collector and the app use.

export const SLUG = /^[a-z0-9][a-z0-9-]{0,39}$/;
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const WORKFLOW = /^[A-Za-z0-9_.-]+$/;

/**
 * The replay suite's project (#106): the sandbox's runs, kept apart from real work. Its rows
 * never count in Work, time to signal, escapes or another project's pages.
 */
export const REPLAY_PROJECT = 'replay';

/** Whether a project's rows are replays, not real work. */
export const is_replay_project = project =>
    String(typeof project === 'string' ? project : project?.project ?? '') === REPLAY_PROJECT;

/** The workflows the first project, InvokeDB, runs Claude in. */
export const DEFAULT_AGENT_WORKFLOWS = [
    'implement',
    'revise',
    'repair',
    'resolve',
    'review',
    'security-fix',
    'deps-update'
];

/** InvokeDB's own project row, the one every project before #11 belonged to. */
export const INVOKEDB_PROJECT = {
    project: 'invokedb',
    name: 'invoke-db',
    repo: 'stevehetzl/invoke-db',
    description: 'The Claude agents that build InvokeDB: implement, review, revise, repair and more.',
    agent_workflows: DEFAULT_AGENT_WORKFLOWS.join(','),
    agent_pr_label: 'agent-pr',
    ci_workflow: 'ci',
    deploy_workflow: 'cd',
    e2e_workflow: 'e2e',
    active: 1
};

/** 'implement' from 'implement', 'implement.yml' or '.github/workflows/implement.yaml'. */
export function workflow_name(value) {
    return String(value || '')
        .trim()
        .split('/')
        .pop()
        .replace(/\.ya?ml$/, '');
}

function list(value) {
    return String(value || '')
        .split(',')
        .map(workflow_name)
        .filter(Boolean);
}

function optional(value) {
    const v = workflow_name(value);
    return v || null;
}

/**
 * A `projects` row checked and turned into settings; throws with what's wrong.
 * @returns {{ project: string, name: string, repo: string, description: string,
 *   agent_workflows: string[], agent_pr_label: string | null, ci_workflow: string | null,
 *   deploy_workflow: string | null, e2e_workflow: string | null, active: boolean }}
 */
export function project_settings(row) {
    const project = String(row?.project || '').trim();
    if (!SLUG.test(project)) {
        throw new Error(
            `project ${JSON.stringify(project)}: lowercase letters, digits and -, at most 40`
        );
    }
    const repo = String(row.repo || '').trim();
    if (!REPO.test(repo)) throw new Error(`${project}: repo must be owner/name`);
    const workflows = list(row.agent_workflows);
    const bad = workflows.find(w => !WORKFLOW.test(w));
    if (bad) throw new Error(`${project}: bad workflow name ${JSON.stringify(bad)}`);
    if (!workflows.length) throw new Error(`${project}: name at least one agent workflow`);
    const label = String(row.agent_pr_label || '').trim();
    return {
        project,
        name: String(row.name || '').trim() || project,
        repo,
        description: String(row.description || '').trim(),
        agent_workflows: workflows,
        agent_pr_label: label || null,
        ci_workflow: optional(row.ci_workflow),
        deploy_workflow: optional(row.deploy_workflow),
        e2e_workflow: optional(row.e2e_workflow),
        // A row without `active` counts as active; 0 turns a project off
        active: row.active === undefined || row.active === null || Number(row.active) !== 0
    };
}

/** The active projects of the table's rows, skipping (and reporting) invalid ones. */
export function active_projects(rows, warn = () => {}) {
    const out = [];
    const seen = new Set();
    for (const row of rows) {
        let p;
        try {
            p = project_settings(row);
        } catch (e) {
            warn(e.message);
            continue;
        }
        if (seen.has(p.project)) {
            warn(`${p.project}: listed twice, the first row wins`);
            continue;
        }
        seen.add(p.project);
        if (p.active) out.push(p);
    }
    return out;
}
