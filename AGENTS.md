# AGENTS.md

Instructions for coding agents in this repo. `README.md` says what it is; `docs/PLAN.md` has the
design (data sources, tables, judges, app pages). Keep both current.

## What this is

agent-evals: agent evaluation, tracing, LLM-as-a-judge, time to signal and an observability
dashboard. The data lives in **InvokeDB** (https://invokedb.com, the owner's own product, repo
`stevehetz/invokedb`, checked out at `~/dev/invokedb`) in the owner's personal account. The first
agent measured is InvokeDB's own GitHub Actions agent pipeline (`implement.yml`, `revise.yml`,
`repair.yml`, `resolve.yml`, `review.yml`, `security-fix.yml`, `deps-update.yml` in
`stevehetz/invokedb`). Status: the tables exist (#1) and the collector fills them (#2); the app
is next.

## Code

- Plain ESM (`.mjs`), Node 22, no dependencies so far. `lib/` is shared by the scripts and,
  later, the app: `parse.mjs` and `signal.mjs` are pure (a job and its log → `runs`/`spans`; a
  PR → a `work_items` row) and have unit tests in `test/` (`npm test`, `node:test`); new pure
  logic gets tests too. `github.mjs` and `invokedb.mjs` are thin clients, `collect.mjs` the
  orchestration.
- **Dates read back from InvokeDB** are `YYYY-MM-DD hh:mm:SS A` in UTC, to the minute (the
  seconds are lost on the way out; stevehetz/invokedb#356). Always parse them with
  `parse_db_date` (`lib/dates.mjs`), never `Date.parse`, which reads them as local time.
  Durations are stored as their own `duration_ms` columns for that reason.
- The collector is idempotent: a workflow run already in `runs` is skipped (after the backfill
  it only lists runs from 2 days before the newest one), spans are written before their run,
  and a work item (keyed by PR) is only updated when a field changed; merged-and-E2E'd or
  closed ones aren't looked at again.
- The agent runs: one per job whose `claude-code-action` step ran. A job's log names its PR,
  issue or branch in `PR:`/`ISSUE:`/`BRANCH:` env lines; the rest comes from the PRs' links.

## Schema

`lib/schema.mjs` is the one definition of the InvokeDB tables (string, number and date columns;
booleans as 1/0 numbers). To change it, edit that file and run `node scripts/setup-tables.mjs`,
which only adds tables and columns. Renames, type changes and drops are done by hand in the app.
The account is marked internal in InvokeDB (no counted caps; done 2026-11-28 with a direct SQL
update, since the admin area refuses an admin's own account).

## How work is tracked

- Issues in this repo, in priority order on the project board **agent-evals**
  (https://github.com/users/stevehetz/projects/2). "What's next" is the top `Todo` item. The
  board adds new open issues by itself (filter `is:issue is:open`).
- Every change has an issue; branch `<issue>-<slug>`, open a PR with `Closes #N`. Merge only when
  the owner says so. Commit or push only when asked or when working an issue.
- **No `Co-Authored-By` or other Claude attribution** in commits or PRs.
- Gaps found in InvokeDB (missing API or MCP features) become issues in `stevehetz/invokedb`,
  not workarounds here when they're small to fix there.

## InvokeDB access

- `.env.local` (gitignored, never commit it or print it): `INVOKEDB_BASE`
  (`https://api.invokedb.com`) and `INVOKEDB_API_KEY` (read-write, all tables). Only server-side
  code and scripts use the key; it must never reach the browser.
- Rows: `POST /api/v1/query`, `/count`, `/create`, `PUT /api/v1/update`, `POST /api/v1/delete`
  (bearer key). See `~/dev/invokedb/AGENTS.md` ("Richer queries", "MCP server") and the per-table
  API docs in the app.
- Schema: the MCP server `POST https://api.invokedb.com/mcp` (JSON-RPC, same bearer key):
  `create_table`, `add_columns` (string, number and date columns only), `list_tables`,
  `describe_table`, `query_rows`, and the row tools. Relations are plain id columns.
- The account is on a plan with caps (rows, API calls a month and per second). Batch writes, and
  tell the owner if a cap gets in the way (an admin can make the account internal).

## Secrets and safety

- The repo is **public**: never commit keys, tokens or `.env*` files.
- Read GitHub data with `gh` (public repo, the owner's login); no tokens in code.
- An `ANTHROPIC_API_KEY` for the judges goes in `.env.local` too, when the judges are built.
