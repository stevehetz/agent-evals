// The InvokeDB tables of docs/PLAN.md: the one place the schema lives. scripts/setup-tables.mjs
// makes them, and the app and the collector import the names from here.
//
// InvokeDB's MCP server takes string, number and date columns. Relations are plain id columns
// (run_id, parent_span_id), joined by the app. Booleans are numbers (1 or 0).

/** @typedef {'string' | 'number' | 'date'} ColumnType */
/** @typedef {{ name: string, type: ColumnType }} Column */
/** @typedef {{ name: string, columns: Column[] }} Table */

const s = name => ({ name, type: 'string' });
const n = name => ({ name, type: 'number' });
const d = name => ({ name, type: 'date' });

/** @type {Table[]} */
export const TABLES = [
    {
        // One agent run (one workflow run)
        name: 'runs',
        columns: [
            s('run_id'),
            s('source'),
            s('agent'),
            n('issue'),
            n('pr'),
            s('model'),
            d('started_at'),
            d('ended_at'),
            n('duration_ms'),
            n('num_turns'),
            n('cost_usd'),
            s('outcome'),
            s('url')
        ]
    },
    {
        // One step inside a run
        name: 'spans',
        columns: [
            s('span_id'),
            s('run_id'),
            s('parent_span_id'),
            s('name'),
            s('kind'),
            d('started_at'),
            n('duration_ms'),
            s('status'),
            s('error')
        ]
    },
    {
        // One issue worked by the agent, end to end
        name: 'work_items',
        columns: [
            n('issue'),
            n('pr'),
            d('labelled_at'),
            d('pr_opened_at'),
            d('first_ci_at'),
            d('first_verdict_at'),
            d('merged_at'),
            d('deployed_at'),
            d('e2e_at'),
            n('review_rounds'),
            n('repairs'),
            s('outcome'),
            n('cost_usd'),
            n('lines_changed')
        ]
    },
    {
        // One case in a dataset
        name: 'eval_cases',
        columns: [s('case_id'), s('dataset'), s('input'), s('expected'), s('tags')]
    },
    {
        // One (case or work item) × judge
        name: 'eval_results',
        columns: [
            s('result_id'),
            s('subject'),
            s('judge'),
            n('score'),
            n('passed'),
            s('reasoning'),
            s('judge_model'),
            d('judged_at'),
            n('cost_usd')
        ]
    },
    {
        // One rubric, versioned
        name: 'judges',
        columns: [s('judge'), n('version'), s('rubric'), s('model'), s('scale')]
    }
];

/** The table names, for code that reads or writes them: TABLE.runs is 'runs'. */
export const TABLE = Object.freeze(Object.fromEntries(TABLES.map(t => [t.name, t.name])));
