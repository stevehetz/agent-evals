import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    agent_name,
    build_run,
    build_spans,
    claude_step,
    parse_job_log,
    run_outcome
} from '../lib/parse.mjs';
import { branch_issue, changed_fields, is_agent_pr, link_maps } from '../lib/collect.mjs';
import { parse_db_date, same_minute } from '../lib/dates.mjs';

// The shape of a real implement.yml job log (2026-11-28), shortened
const LOG = [
    '2026-11-28T12:01:31.2088638Z [36;1mfail() { echo "::error::#$ISSUE $1"; exit 1; }[0m',
    '2026-11-28T12:01:31.2144696Z   ISSUE: 345',
    '2026-11-28T12:01:31.2144800Z   PROMPT: PR #999 (branch `nope`, ...',
    '2026-11-28T12:01:31.7504776Z   ISSUE: 345',
    '2026-11-28T12:01:48.5350309Z SDK options: {',
    '2026-11-28T12:01:48.5350527Z   "model": "claude-opus-5-5",',
    '2026-11-28T12:01:48.5357135Z }',
    '2026-11-28T12:01:49.1017741Z {',
    '2026-11-28T12:01:49.1018484Z   "type": "system",',
    '2026-11-28T12:01:49.1019018Z   "subtype": "init",',
    '2026-11-28T12:01:49.1020150Z   "model": "claude-opus-5-5"',
    '2026-11-28T12:01:49.1020639Z }',
    '2026-11-28T12:06:06.6888786Z {',
    '2026-11-28T12:06:06.6889062Z   "type": "result",',
    '2026-11-28T12:06:06.6889294Z   "subtype": "success",',
    '2026-11-28T12:06:06.6889516Z   "is_error": false,',
    '2026-11-28T12:06:06.6889731Z   "duration_ms": 257681,',
    '2026-11-28T12:06:06.6889946Z   "num_turns": 58,',
    '2026-11-28T12:06:06.6890184Z   "total_cost_usd": 1.7092889999999996,',
    '2026-11-28T12:06:06.6890676Z   "modelUsage": {',
    '2026-11-28T12:06:06.6892146Z     "claude-opus-5-5": { "contextWindow": 1000000 }',
    '2026-11-28T12:06:06.6893683Z   }',
    '2026-11-28T12:06:06.6893844Z }',
    '2026-11-28T12:06:07.0306042Z Log saved to /home/runner/work/_temp/claude-execution-output.json'
].join('\n');

const JOB = {
    id: 140971661919,
    name: 'implement',
    conclusion: 'success',
    started_at: '2026-11-28T12:01:29Z',
    completed_at: '2026-11-28T12:06:14Z',
    html_url: 'https://github.com/stevehetzl/invokedb/actions/runs/1/job/140971661919',
    steps: [
        {
            number: 1,
            name: 'Set up job',
            conclusion: 'success',
            started_at: '2026-11-28T12:01:29Z',
            completed_at: '2026-11-28T12:01:31Z'
        },
        {
            number: 6,
            name: 'Skipped one',
            conclusion: 'skipped',
            started_at: null,
            completed_at: null
        },
        {
            number: 7,
            name: 'Run anthropics/claude-code-action@v1',
            conclusion: 'success',
            started_at: '2026-11-28T12:01:35Z',
            completed_at: '2026-11-28T12:06:07Z'
        },
        {
            number: 16,
            name: 'Post Run anthropics/claude-code-action@v1',
            conclusion: 'success',
            started_at: '2026-11-28T12:06:11Z',
            completed_at: '2026-11-28T12:06:11Z'
        }
    ]
};
const RUN = { id: 46142606817 };
const NO_LINKS = { pr_by_branch: new Map(), pr_by_issue: new Map(), issue_by_pr: new Map() };

test('parse_job_log reads the env lines, the model and the result block', () => {
    const p = parse_job_log(LOG);
    assert.equal(p.issue, 345);
    assert.equal(p.pr, null);
    assert.equal(p.branch, null);
    assert.equal(p.model, 'claude-opus-5-5');
    assert.deepEqual(p.result, {
        subtype: 'success',
        is_error: false,
        duration_ms: 257681,
        num_turns: 58,
        total_cost_usd: 1.7092889999999996
    });
});

test('parse_job_log takes the first PR and BRANCH lines and ignores other keys', () => {
    const log = [
        'x   PROMPT: PR #1',
        '2026-01-01T00:00:00Z   PR: 335',
        '2026-01-01T00:00:00Z   BRANCH: 329-mcp-create-tables',
        '2026-01-01T00:00:00Z   PR: 400'
    ].join('\n');
    const p = parse_job_log(log);
    assert.equal(p.pr, 335);
    assert.equal(p.branch, '329-mcp-create-tables');
    assert.equal(p.result, null);
});

test('parse_job_log survives an empty or missing log and a broken block', () => {
    assert.deepEqual(parse_job_log(null), {
        pr: null,
        issue: null,
        branch: null,
        model: null,
        result: null
    });
    const broken = parse_job_log('2026-01-01T00:00:00Z {\n2026-01-01T00:00:00Z   "type": \n}');
    assert.equal(broken.result, null);
});

test('an error result: max turns', () => {
    const log = LOG.replace('"subtype": "success"', '"subtype": "error_max_turns"').replace(
        '"is_error": false',
        '"is_error": true'
    );
    const p = parse_job_log(log);
    assert.equal(p.result.is_error, true);
    const spans = build_spans({ run: RUN, job: JOB, parsed: p });
    assert.equal(spans.find(s => s.kind === 'llm').error, 'error_max_turns');
    assert.equal(build_run({ workflow_path: 'x', run: RUN, job: JOB, parsed: p, links: NO_LINKS }).outcome, 'error');
});

test('agent_name and claude_step', () => {
    assert.equal(agent_name('.github/workflows/security-fix.yml'), 'security-fix');
    assert.equal(agent_name('implement'), 'implement');
    assert.equal(claude_step(JOB).number, 7);
    assert.equal(claude_step({ steps: [{ ...JOB.steps[2], conclusion: 'skipped' }] }), null);
    assert.equal(claude_step({ steps: [JOB.steps[0]] }), null);
});

test('run_outcome falls back to the step without a result', () => {
    assert.equal(run_outcome({ conclusion: 'cancelled' }, null), 'cancelled');
    assert.equal(run_outcome({ conclusion: 'failure' }, null), 'error');
    assert.equal(run_outcome({ conclusion: 'success' }, null), 'success');
    assert.equal(run_outcome({ conclusion: 'success' }, { is_error: true }), 'error');
});

test('build_run fills the PR from the issue, and the issue from the PR', () => {
    const links = {
        pr_by_branch: new Map([['329-mcp-create-tables', 335]]),
        pr_by_issue: new Map([[345, 347]]),
        issue_by_pr: new Map([[335, 329]])
    };
    const run = build_run({
        project: 'invokedb',
        workflow_path: '.github/workflows/implement.yml',
        run: RUN,
        job: JOB,
        parsed: parse_job_log(LOG),
        links
    });
    assert.deepEqual(run, {
        run_id: '46142606817-140971661919',
        source: 'github-actions',
        agent: 'implement',
        issue: 345,
        pr: 347,
        model: 'claude-opus-5-5',
        started_at: JOB.started_at,
        ended_at: JOB.completed_at,
        duration_ms: 285000,
        num_turns: 58,
        cost_usd: 1.7092889999999996,
        outcome: 'success',
        url: JOB.html_url,
        project: 'invokedb'
    });
    const repair = build_run({
        workflow_path: 'repair',
        run: RUN,
        job: JOB,
        parsed: { pr: null, issue: null, branch: '329-mcp-create-tables', model: null, result: null },
        links
    });
    assert.equal(repair.pr, 335);
    assert.equal(repair.issue, 329);
});

test('build_spans: the job, its steps that ran, the Claude step as llm', () => {
    const spans = build_spans({ run: RUN, job: JOB, parsed: parse_job_log(LOG) });
    assert.deepEqual(
        spans.map(s => [s.span_id, s.parent_span_id, s.kind, s.duration_ms]),
        [
            ['140971661919', null, 'job', 285000],
            ['140971661919.1', '140971661919', 'step', 2000],
            ['140971661919.7', '140971661919', 'llm', 257681],
            ['140971661919.16', '140971661919', 'step', 0]
        ]
    );
    assert.ok(spans.every(s => s.run_id === '46142606817-140971661919'));
});

test('link_maps and branch_issue', () => {
    const pr = (number, head, issue, agent) => ({
        number,
        head,
        issue: issue ? { number: issue } : null,
        labels: agent ? ['agent-pr'] : [],
        label_events: []
    });
    const prs = [pr(10, '5-a', 5, true), pr(11, '5-b', null, false), pr(12, 'main-fix', null, false)];
    const m = link_maps(prs, 'agent-pr');
    assert.equal(m.pr_by_branch.get('5-b'), 11);
    assert.equal(m.pr_by_issue.get(5), 10, 'the agent PR wins over a later non-agent PR');
    assert.equal(
        link_maps(prs, null).pr_by_issue.get(5),
        10,
        'without a label the first PR for the issue wins'
    );
    assert.equal(is_agent_pr(prs[0], 'agent-pr'), true);
    assert.equal(is_agent_pr(prs[0], null), false, 'no label, no agent PRs');
    assert.equal(
        is_agent_pr({ labels: [], label_events: [{ name: 'bot-pr', at: 'x' }] }, 'bot-pr'),
        true,
        'a label taken off later still counts'
    );
    assert.equal(m.issue_by_pr.get(11), 5, 'from the branch name');
    assert.equal(m.issue_by_pr.has(12), false);
    assert.equal(branch_issue('333-demo'), 333);
    assert.equal(branch_issue('claude/fix-1'), null);
});

test('parse_db_date reads InvokeDB date cells as UTC', () => {
    assert.equal(parse_db_date('2026-11-28 12:01:00 PM'), Date.parse('2026-11-28T12:01:00Z'));
    assert.equal(parse_db_date('2026-11-28 12:01:00 AM'), Date.parse('2026-11-28T00:01:00Z'));
    assert.equal(parse_db_date('2026-11-28 01:30:50 PM'), Date.parse('2026-11-28T13:30:00.500Z'));
    assert.equal(parse_db_date('2026-11-28T12:01:29Z'), Date.parse('2026-11-28T12:01:29Z'));
    assert.ok(Number.isNaN(parse_db_date(null)));
    assert.equal(same_minute('2026-11-28 12:01:00 PM', '2026-11-28T12:01:59Z'), true);
    assert.equal(same_minute('2026-11-28 12:01:00 PM', '2026-11-28T12:02:00Z'), false);
});

test('changed_fields compares dates to the minute and skips nulls', () => {
    const row = { pr: 5, merged_at: '2026-11-28 12:00:00 PM', outcome: 'open', cost_usd: 1.5 };
    assert.deepEqual(
        changed_fields(row, {
            pr: 5,
            merged_at: '2026-11-28T12:00:41Z',
            outcome: 'merged',
            cost_usd: 1.5,
            e2e_at: null
        }),
        { outcome: 'merged' }
    );
});

test('changed_fields: an empty stored number differs from 0 (#137)', () => {
    for (const before of [null, undefined, '']) {
        assert.deepEqual(changed_fields({ pr: 5, escaped: before }, { pr: 5, escaped: 0 }), {
            escaped: 0
        });
    }
    assert.deepEqual(changed_fields({ pr: 5, escaped: 0 }, { pr: 5, escaped: 0 }), {});
    assert.deepEqual(changed_fields({ pr: 5, escaped: '0' }, { pr: 5, escaped: 0 }), {});
});
