# AGENTS.md

Instructions for coding agents in this repo. `README.md` says what it is; `docs/PLAN.md` has the
design (data sources, tables, judges, app pages). Keep both current.

## What this is

agent-evals: agent evaluation, tracing, LLM-as-a-judge, time to signal and an observability
dashboard. The data lives in **InvokeDB** (https://invokedb.com, the owner's own product, repo
`stevehetz/invokedb`, checked out at `~/dev/invokedb`) in the owner's personal account. The first
agent measured is InvokeDB's own GitHub Actions agent pipeline (`implement.yml`, `revise.yml`,
`repair.yml`, `resolve.yml`, `review.yml`, `security-fix.yml`, `deps-update.yml` in
`stevehetz/invokedb`). Status: the tables (#1), the collector (#2) and the app's overview, runs
and trace pages (#3) are built.

## Code

- Node 22. `lib/` is plain ESM (`.mjs`, JSDoc), shared by the scripts and the app:
  `parse.mjs`, `signal.mjs` and `stats.mjs` are pure (a job and its log → `runs`/`spans`; a PR →
  a `work_items` row; runs → the overview and a trace's waterfall) and have unit tests in
  `test/` (`npm test`, `node:test`); new pure logic gets tests too. `github.mjs` and
  `invokedb.mjs` are thin clients, `collect.mjs` the orchestration.
- **The app** is Next.js 16 (App Router, TypeScript) with **Cache Components** on: read
  `node_modules/next/dist/docs/` before changing how pages fetch (the block below). Every page
  reads InvokeDB at request time: an async component inside `<Suspense>` that first awaits
  `connection()`, so `next build` never needs the key (CI builds without it). The reads in
  `lib/data.ts` are `'use cache'` + `cacheLife('minutes')`. `lib/data.ts` imports
  `server-only`: the key must never reach the browser, and nothing named `NEXT_PUBLIC_*` holds
  it. Client components (`'use client'`) get plain data only (no functions as props).
- Look: colours are tokens in `app/globals.css` (light, and dark from the device or
  `data-theme`), from the dataviz reference palette: each agent has a fixed categorical slot
  (`agent_color` in `lib/format.ts`, the order of `AGENTS` in `lib/stats.mjs`), outcomes use the
  status colours with their word. Charts are hand-drawn SVG (`components/bar-chart.tsx`, hover
  tooltip, a table view), no chart library. Works at phone width.
- CI (`.github/workflows/ci.yml`): lint, typecheck (`next typegen && tsc`), tests and build on
  every PR and push to `main`.
- **Hosting: Vercel**, live at https://agent-evals-flax.vercel.app (`agent-evals.vercel.app` is
  someone else's). The project `agent-evals` is on the owner's **personal Hobby account**, team
  slug `steve-cfd0` (sign in with **Continue with GitHub**; signing in by email lands on a
  different account, Dirty Devices LLC). Vercel's GitHub integration deploys `main` to
  production and every PR to a preview (its own URL, behind Vercel's login). Env vars in the
  project (Production and Preview): `INVOKEDB_API_KEY`, a **read-only** key for all tables
  (`agent-evals-vercel`; the read-write key stays in `.env.local` for the collector), and
  `INVOKEDB_BASE`. Nothing in the repo configures Vercel; a new env var is added in the
  project's settings, then redeployed.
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

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
