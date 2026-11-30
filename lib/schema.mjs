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
        // One project: a GitHub repo whose agents run in GitHub Actions (#11). `project` is the
        // slug used in URLs and on every other table's rows
        name: 'projects',
        columns: [
            s('project'),
            s('name'),
            s('repo'),
            s('description'),
            s('agent_workflows'),
            s('agent_pr_label'),
            s('ci_workflow'),
            s('deploy_workflow'),
            s('e2e_workflow'),
            n('active')
        ]
    },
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
            s('url'),
            s('project'),
            // A replayed case's run (#106, project `replay`): its issue's marker
            // `replay:<label>:<case id>` (lib/replay.mjs); empty on every other run
            s('replay_label'),
            s('case_id')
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
            n('lines_changed'),
            s('project'),
            // Escaped defects (#15, lib/escapes.mjs): 1/0 once 7 days have passed since the
            // merge (null before), the fixing PR, the kind and the shared files (', ' between)
            n('escaped'),
            n('escaped_by'),
            s('escape_kind'),
            s('escape_files'),
            // A replayed case's PR (#106, project `replay`): its label and case, whether its
            // first CI run passed (1/0), and its runs' turns and duration (cost_usd above)
            s('replay_label'),
            s('case_id'),
            n('checks'),
            n('num_turns'),
            n('duration_ms')
        ]
    },
    {
        // One case in a dataset
        name: 'eval_cases',
        columns: [
            s('case_id'),
            s('dataset'),
            s('input'),
            s('expected'),
            s('tags'),
            s('project')
        ]
    },
    {
        // One (case or work item) × judge version (#5, lib/judges.mjs). `result_id` is
        // project:pr:<n>:<judge>:v<version>, and a replayed case's (#106)
        // replay:<label>:<case id>:<judge>:v<version>, with its `replay_label` and `case_id`; `score` 0..1 and `passed` 1/0 are null when the
        // judge couldn't judge it (`reasoning` says why); `details` is the judge's JSON answer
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
            n('cost_usd'),
            s('project'),
            n('pr'),
            n('judge_version'),
            s('details'),
            s('replay_label'),
            s('case_id')
        ]
    },
    {
        // One rubric, versioned
        name: 'judges',
        columns: [s('judge'), n('version'), s('rubric'), s('model'), s('scale')]
    },
    {
        // The owner's hand labels (#5): one row per PR × judge, made by
        // `npm run judge -- --sample-labels N` with `passed` empty for the owner to fill in
        // (1 or 0) in InvokeDB. They measure how often each judge agrees with the owner
        name: 'labels',
        columns: [
            s('project'),
            n('pr'),
            s('title'),
            s('url'),
            s('judge'),
            s('question'),
            n('passed'),
            s('note')
        ]
    },
    {
        // Work's copy of every board item (#30, #77): written by the refresh (lib/boards-sync.mjs,
        // only what changed), read by the Work page. One row per board item, plus open PRs
        // waiting on the owner with no board (`board` empty). Keyed by `item_id`
        name: 'board_items',
        columns: [
            s('item_id'),
            n('board'),
            s('board_title'),
            n('position'),
            s('kind'),
            s('repo'),
            n('number'),
            s('title'),
            s('url'),
            s('state'),
            s('status'),
            s('labels'),
            s('assignees'),
            n('pr'),
            s('pr_state'),
            d('updated_at'),
            d('closed_at')
        ]
    },
    {
        // One row, `id` 'boards' (#77): when board_items was last read from GitHub
        // (`fetched_at`, as epoch ms), a refresh in progress since `refreshing_at` (the lock;
        // 0 when none), when the Mac mini's pinger last called (`pinged_at`), and the last
        // refresh's error, if any
        name: 'board_sync',
        columns: [s('id'), n('fetched_at'), n('refreshing_at'), n('pinged_at'), n('rows'), s('error')]
    },
    {
        // InvokeDB's copy of the live pipeline (#81), written by the boards' refresh, read by
        // Work's Running now and Pipeline column (lib/live-copy.mjs). Keyed by `key`: a run
        // (`run:<repo>:<id>`, `number` the run's id), an open PR (`pr:<repo>:<n>`), a repo
        // GitHub wouldn't read (`failed:<repo>`), and the `meta` row with the read's time
        // (`fetched_at`, epoch ms). `started_at` is the run's ISO start, kept as text
        name: 'live_pipeline',
        columns: [
            s('key'),
            s('kind'),
            s('repo'),
            n('number'),
            s('agent'),
            s('status'),
            s('started_at'),
            s('url'),
            n('pr'),
            n('issue'),
            s('head'),
            s('labels'),
            s('ci'),
            n('fetched_at'),
            s('error')
        ]
    }
];

/** The table names, for code that reads or writes them: TABLE.runs is 'runs'. */
export const TABLE = Object.freeze(Object.fromEntries(TABLES.map(t => [t.name, t.name])));
