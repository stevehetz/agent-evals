// The one place the app's terms are defined (#27): the `<Term>` tooltips and the /about page
// both read it. One or two plain sentences each, for someone new to agent evals.

export type Group = 'Basics' | 'Numbers' | 'Time to signal' | 'Escaped defects' | 'Evals' | 'Work';

export interface Entry {
    term: string;
    group: Group;
    definition: string;
}

export const GROUPS: Group[] = ['Basics', 'Numbers', 'Time to signal', 'Escaped defects', 'Evals', 'Work'];

export const GLOSSARY = {
    project: {
        term: 'Project',
        group: 'Basics',
        definition:
            'A GitHub repo whose agents are Claude Code running in GitHub Actions. Every number under Evals belongs to one project; the Project menu at the top of each Evals page switches between them.'
    },
    agent: {
        term: 'Agent',
        group: 'Basics',
        definition:
            'One GitHub Actions workflow that runs Claude Code for a job, such as implement (build an issue), review, revise or repair (fix failed CI).'
    },
    run: {
        term: 'Run',
        group: 'Basics',
        definition: 'One job of an agent’s workflow in which Claude Code ran: one attempt at its task.'
    },
    quiet: {
        term: 'Quiet',
        group: 'Basics',
        definition:
            'A project with no agent run in the range shown. Its pages then show the same range up to its last run, and say so, rather than nothing.'
    },
    trace: {
        term: 'Trace',
        group: 'Basics',
        definition:
            'A run’s timeline: each step of the job as a bar from when it started to when it ended, so you can see where the time went.'
    },
    span: {
        term: 'Span',
        group: 'Basics',
        definition:
            'One timed piece of a trace: the whole job, one of its steps, or the Claude step itself.'
    },
    work_item: {
        term: 'Work item',
        group: 'Basics',
        definition:
            'One agent pull request followed from its issue being handed to the agent to its change running in production.'
    },
    outcome: {
        term: 'Outcome',
        group: 'Basics',
        definition:
            'How a run ended: success, error (it failed) or cancelled. For a work item: merged, closed, open, held for the owner or stuck.'
    },
    turns: {
        term: 'Turns',
        group: 'Basics',
        definition:
            'How many back-and-forths Claude had in a run: each turn is one model reply, usually with a tool call.'
    },
    success_rate: {
        term: 'Success rate',
        group: 'Numbers',
        definition: 'The share of runs whose outcome was success.'
    },
    cost: {
        term: 'Cost',
        group: 'Numbers',
        definition:
            'The API-equivalent price Claude Code reports for each run: its tokens at Anthropic’s list prices. It is not what a Claude subscription is billed.'
    },
    median: {
        term: 'Median',
        group: 'Numbers',
        definition: 'The middle value: half the items took less, half took more. A typical case.'
    },
    p90: {
        term: 'p90',
        group: 'Numbers',
        definition:
            'The 90th percentile: 9 in 10 items took less than this. It shows the slow tail the median hides.'
    },
    time_to_signal: {
        term: 'Time to signal',
        group: 'Time to signal',
        definition:
            'How long from handing an issue to an agent until something says whether the change worked: the issue’s agent label to E2E tests passing after the deploy.'
    },
    gap: {
        term: 'Gap',
        group: 'Time to signal',
        definition: 'The time between two steps of a work item. Time to signal is split into gaps.'
    },
    gap_build: {
        term: 'Agent builds',
        group: 'Time to signal',
        definition: 'From the issue’s agent label to the agent opening its pull request.'
    },
    gap_ci: {
        term: 'CI',
        group: 'Time to signal',
        definition: 'From the pull request opening to the first result of its automated checks.'
    },
    gap_review: {
        term: 'Review',
        group: 'Time to signal',
        definition:
            'From the pull request opening to the review agent’s first verdict (ok or changes). It runs alongside CI.'
    },
    gap_merge: {
        term: 'To merge',
        group: 'Time to signal',
        definition:
            'From whichever of CI and the review answered last to the merge: revisions, repairs and waiting for the owner.'
    },
    gap_deploy: {
        term: 'Deploy',
        group: 'Time to signal',
        definition: 'From the merge to the change being deployed.'
    },
    gap_e2e: {
        term: 'E2E',
        group: 'Time to signal',
        definition:
            'From the deploy to the end-to-end tests passing against it: the change works where users are.'
    },
    gap_total: {
        term: 'Total',
        group: 'Time to signal',
        definition: 'The whole way, from the agent label to E2E passed.'
    },
    escape: {
        term: 'Escaped defect',
        group: 'Escaped defects',
        definition:
            'A merged agent PR that needed fixing within 7 days of its merge: a bug fix, repair or security PR named it or changed lines it added (a shared file isn’t enough), a PR reverted it, or its issue was reopened.'
    },
    escape_rate: {
        term: 'Escape rate',
        group: 'Escaped defects',
        definition:
            'Escaped PRs over the merged PRs that are decided, that is merged at least 7 days ago.'
    },
    escape_fix: {
        term: 'Bug fix',
        group: 'Escaped defects',
        definition:
            'An escape found by a later PR that closes a bug issue and names the agent’s PR or its issue, or changes lines the agent’s PR added.'
    },
    escape_repair: {
        term: 'Repair',
        group: 'Escaped defects',
        definition:
            'An escape found by a repair agent’s PR that, after the merge, names the agent’s PR or its issue, or changes lines it added.'
    },
    escape_security: {
        term: 'Security fix',
        group: 'Escaped defects',
        definition:
            'An escape found by a CodeQL security-fix PR that names the agent’s PR or its issue, or changes lines it added.'
    },
    escape_revert: {
        term: 'Revert',
        group: 'Escaped defects',
        definition: 'An escape found by a merged PR that undoes the agent’s PR.'
    },
    escape_reopened: {
        term: 'Issue reopened',
        group: 'Escaped defects',
        definition: 'An escape found by the PR’s issue being reopened: it wasn’t really done.'
    },
    judge: {
        term: 'Judge',
        group: 'Evals',
        definition:
            'An LLM given a rubric that reads a finished agent PR with its issue and scores one question about it, such as whether it stayed in scope.'
    },
    score: {
        term: 'Score',
        group: 'Evals',
        definition:
            'A judge’s answer as a number from 0 (bad) to 1 (good); each judge has its own threshold for passing.'
    },
    pass_rate: {
        term: 'Pass rate',
        group: 'Evals',
        definition:
            'The share of judged PRs a judge passed, over those it could score. A PR with a “Done when” item only partly met passes (listed under Partly met); one not met fails.'
    },
    replay_label: {
        term: 'Replay label',
        group: 'Evals',
        definition:
            'The name of one replay of the suite’s past issues in the sandbox under one setup of the pipeline (its ref and model). A label named v1… is a baseline: the pipeline as released.'
    },
    replay_checks: {
        term: 'Checks (replay)',
        group: 'Evals',
        definition:
            'Whether a replayed case’s PR passed its first finished CI run: lint, typecheck, tests and build.'
    },
    board: {
        term: 'Board',
        group: 'Work',
        definition:
            'A GitHub Project board: one per repo, holding its issues in priority order with a Status of Backlog, Todo, In Progress or Done. The agents take work from the top.'
    },
    backlog: {
        term: 'Backlog',
        group: 'Work',
        definition:
            'Open items on a board whose Status is Backlog: on the board but not planned yet. Work shows them in their own group, closed until you open it. The agents only work an item labelled agent, whatever its Status.'
    },
    needs_you: {
        term: 'Needs you',
        group: 'Work',
        definition:
            'Open issues labelled needs-owner, agent-stuck or you (not you alone in Backlog), and open PRs labelled needs-owner or hold (ready to merge first; Conflicts if it won’t merge cleanly).'
    },
    pipeline_stage: {
        term: 'Pipeline stage',
        group: 'Work',
        definition:
            'Where an open issue or PR is in the agent pipeline, from its labels, its PR’s CI and the agent run going now (linked, with how long it has run): Queued, Implementing, In review, Ready to merge…'
    }
} satisfies Record<string, Entry>;

export type TermKey = keyof typeof GLOSSARY;

/** The entries of a group, in the order above. */
export function entries(group: Group): [TermKey, Entry][] {
    return (Object.entries(GLOSSARY) as [TermKey, Entry][]).filter(([, e]) => e.group === group);
}
