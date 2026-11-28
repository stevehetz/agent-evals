// Pure rules that turn a GitHub Actions job (and its log) of the InvokeDB agent pipeline into
// a `runs` row and its `spans` rows (lib/schema.mjs). No I/O here; lib/collect.mjs fetches.

export const SOURCE = 'invokedb-pipeline';

// The workflows whose jobs run Claude (claude-code-action), by file name
export const AGENT_WORKFLOWS = [
    'implement',
    'revise',
    'repair',
    'resolve',
    'review',
    'security-fix',
    'deps-update'
];

const CLAUDE_STEP = /anthropics\/claude-code-action/;
const TIMESTAMP_PREFIX = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z ?/;
// The step env lines GitHub prints, e.g. "  PR: 335"; the workflows name their PR, issue and
// branch this way
const ENV_LINE = /^ {2}(PR|ISSUE|BRANCH): (\S.*)$/;
// A pretty-printed JSON block Claude Code prints stays under this many lines
const MAX_BLOCK_LINES = 400;

/** 'implement' from '.github/workflows/implement.yml'. */
export function agent_name(workflow_path) {
    const base = String(workflow_path).split('/').pop() || '';
    return base.replace(/\.ya?ml$/, '');
}

/** The job's Claude step, or null when it has none or it didn't run. */
export function claude_step(job) {
    const step = (job.steps || []).find(s => CLAUDE_STEP.test(s.name) && !/^Post /.test(s.name));
    if (!step || step.conclusion === 'skipped' || !step.started_at) return null;
    return step;
}

/**
 * Reads a job log: the first PR, ISSUE and BRANCH env lines, the model from Claude Code's
 * `system` block and its `result` block (cost, turns, duration, error).
 */
export function parse_job_log(text) {
    const lines = String(text || '')
        .split(/\r?\n/)
        .map(l => l.replace(TIMESTAMP_PREFIX, ''));
    const env = {};
    let model = null;
    let result = null;
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const m = ENV_LINE.exec(line);
        if (m && env[m[1]] === undefined) env[m[1]] = m[2].trim();
        if (line !== '{') continue;
        let j = i + 1;
        while (j < lines.length && lines[j] !== '}' && j - i < MAX_BLOCK_LINES) j++;
        if (lines[j] !== '}') continue;
        let block = null;
        try {
            block = JSON.parse(lines.slice(i, j + 1).join('\n'));
        } catch {
            continue;
        }
        if (block?.type === 'system' && block.model && !model) model = block.model;
        if (block?.type === 'result' && !result) {
            result = {
                subtype: block.subtype ?? null,
                is_error: Boolean(block.is_error),
                duration_ms: num(block.duration_ms),
                num_turns: num(block.num_turns),
                total_cost_usd: num(block.total_cost_usd)
            };
        }
        i = j;
    }
    return {
        pr: int(env.PR),
        issue: int(env.ISSUE),
        branch: env.BRANCH || null,
        model,
        result
    };
}

/** success, error or cancelled, from Claude's result when there is one, else the step's. */
export function run_outcome(step, result) {
    if (result) return result.is_error ? 'error' : 'success';
    if (step?.conclusion === 'cancelled') return 'cancelled';
    if (step?.conclusion === 'success') return 'success';
    return 'error';
}

/** The `runs` row's id: one row per agent job of a workflow run. */
export function run_id_of(run, job) {
    return `${run.id}-${job.id}`;
}

/**
 * The `runs` row. `links` maps a branch to its PR and a PR or issue to the other
 * ({ pr_by_branch, pr_by_issue, issue_by_pr }), for workflows that name only one of them.
 */
export function build_run({ workflow_path, run, job, parsed, links }) {
    const step = claude_step(job);
    const { result } = parsed;
    let pr = parsed.pr;
    let issue = parsed.issue;
    if (!pr && parsed.branch) pr = links.pr_by_branch.get(parsed.branch) ?? null;
    if (!pr && issue) pr = links.pr_by_issue.get(issue) ?? null;
    if (!issue && pr) issue = links.issue_by_pr.get(pr) ?? null;
    return {
        run_id: run_id_of(run, job),
        source: SOURCE,
        agent: agent_name(workflow_path),
        issue,
        pr,
        model: parsed.model,
        started_at: job.started_at,
        ended_at: job.completed_at,
        duration_ms: ms_between(job.started_at, job.completed_at),
        num_turns: result?.num_turns ?? null,
        cost_usd: result?.total_cost_usd ?? null,
        outcome: run_outcome(step, result),
        url: job.html_url
    };
}

/** The `spans` rows: the job, then each step that ran; the Claude step is the `llm` span. */
export function build_spans({ run, job, parsed }) {
    const run_id = run_id_of(run, job);
    const job_span = `${job.id}`;
    const spans = [
        {
            span_id: job_span,
            run_id,
            parent_span_id: null,
            name: job.name,
            kind: 'job',
            started_at: job.started_at,
            duration_ms: ms_between(job.started_at, job.completed_at),
            status: job.conclusion,
            error: null
        }
    ];
    const claude = claude_step(job);
    for (const step of job.steps || []) {
        if (!step.started_at || step.conclusion === 'skipped') continue;
        const is_llm = step === claude;
        const result = is_llm ? parsed.result : null;
        spans.push({
            span_id: `${job.id}.${step.number}`,
            run_id,
            parent_span_id: job_span,
            name: step.name,
            kind: is_llm ? 'llm' : 'step',
            started_at: step.started_at,
            duration_ms: result?.duration_ms ?? ms_between(step.started_at, step.completed_at),
            status: step.conclusion,
            error: result?.is_error
                ? result.subtype || 'error'
                : step.conclusion === 'failure'
                  ? 'failure'
                  : null
        });
    }
    return spans;
}

export function ms_between(from, to) {
    if (!from || !to) return null;
    const ms = Date.parse(to) - Date.parse(from);
    return Number.isFinite(ms) && ms >= 0 ? ms : null;
}

function num(v) {
    return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function int(v) {
    return typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : null;
}
