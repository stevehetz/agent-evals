# Plan

_Started 2026-11-28._

## Goal

A public portfolio piece: agent evaluation, tracing and observability, with InvokeDB as the
store and a Next.js app on top. It starts by measuring the agent pipeline of
[stevehetzl/invoke-db](https://github.com/stevehetzl/invoke-db) and can take other agents later
(through a small tracing SDK). Renamed agent-evals → **agent-console** on 2026-11-29: it's
also the pipeline's console (the Work page, #30), next to the measuring.

## Where the data comes from (first source: the InvokeDB pipeline)

All public, through the GitHub API:

- **Workflow runs** of `implement.yml`, `revise.yml`, `repair.yml`, `resolve.yml`,
  `review.yml`, `security-fix.yml`, `deps-update.yml`: start, end, conclusion, jobs and steps
  with timings.
- **The Claude result line in each run's log**: `total_cost_usd`, `num_turns`, `duration_ms`,
  `is_error`, `subtype` (checked 2026-11-28: present in `implement.yml` logs).
- **Pull requests labelled `agent-pr`** (76 merged on 2026-11-28) and their issues: opened,
  labels over time (`review-ok`, `review-changes`, `agent-stuck`, `hold`), review verdicts,
  revision rounds, CI results, merge time, diff size.
- **Deploys and E2E** (`cd.yml`, `e2e.yml`) after each merge.

## Tables in InvokeDB

Made by a setup script through InvokeDB's MCP server (`create_table`, which takes string, number
and date columns), so the schema is code. Relations are plain id columns (`run_id`,
`parent_span_id`), not link columns: traces are many rows and are joined by the app.

| Table          | One row per                           | Main columns                                                                                                                                                                                                         |
| -------------- | ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `runs`         | agent run (one workflow run)          | `run_id`, `source` (`invokedb-pipeline`), `agent` (implement, revise, repair, …), `issue`, `pr`, `model`, `started_at`, `ended_at`, `duration_ms`, `num_turns`, `cost_usd`, `outcome` (success, error, stuck), `url` |
| `spans`        | step inside a run                     | `span_id`, `run_id`, `parent_span_id`, `name`, `kind` (job, step, llm, tool), `started_at`, `duration_ms`, `status`, `error`                                                                                         |
| `work_items`   | issue worked by the agent, end to end | `issue`, `pr`, `labelled_at`, `pr_opened_at`, `first_ci_at`, `first_verdict_at`, `merged_at`, `deployed_at`, `e2e_at`, `review_rounds`, `repairs`, `outcome`, `cost_usd` (sum of its runs), `lines_changed`          |
| `eval_cases`   | case in a dataset                     | `case_id`, `dataset`, `input`, `expected`, `tags`                                                                                                                                                                    |
| `eval_results` | (case or work item) × judge           | `result_id`, `subject` (case id or PR), `judge`, `score`, `passed`, `reasoning`, `judge_model`, `judged_at`, `cost_usd`                                                                                              |
| `judges`       | rubric                                | `judge`, `version`, `rubric`, `model`, `scale`                                                                                                                                                                       |

## Time to signal

For each work item: labelled → PR opened → first CI result → first review verdict → merged →
deployed → E2E passed. The dashboard shows each gap's median and p90 over time, and which one
grew.

## Escaped defects (#15)

The companion to time to signal: "passed" isn't "right". A merged agent PR **escaped** if,
within 7 days of its merge, a bug-fix, repair or security PR named it or its issue, or removed
or changed a line it added (#167: matched by content in the same file; lockfiles, `docs/`,
`*.md`, test files, smoke scripts and short or punctuation-only lines don't count; sharing a
file alone, rule v1, no longer does), a revert of it merged, or its issue was reopened.
Rules in `lib/escapes.mjs`; `work_items` gets `escaped` (1/0, null until the 7 days have
passed), `escaped_by`, `escape_kind` (`fix`, `repair`, `security`, `revert`, `reopened`),
`escape_files`, `escape_note` (`named`, or the lines rewritten) and `escape_rule` (`v2`). The
collector decides rows of an older rule again, `REDECIDE_PER_RUN` (10) per project and run.
The Time to signal page shows the escape rate (escaped / decided merged items) per day or week
of the merge, and each escape with the PR that fixed it, its files and the evidence, for a
person to judge.

## LLM as a judge (#5, built)

Run over merged and closed agent PRs (issue body + the owner's comments + "Done when" + the
PR's description and diff; not the review's threads, so the judges stay independent of the
reviewer they measure), on Claude Haiku 5.5 with structured outputs, about $0.007 a PR:

- **Scope:** did the PR stay inside its issue? (in scope, minor extras, out of scope)
- **Done when met:** each checklist item met, partly, not met or can't tell, with a quote from
  the diff. Since v2 (#162) it also gets the CI result on the PR's last commit and the review's
  verdict label (facts a diff can't show: an item about checks passing is decided from CI), and
  fails only on an item not met; a PR whose only gaps are partly-met items passes and the page
  marks it "Partly met", apart from the failures. The page's one "Judgments" list (#168) shows
  every judgment, filtered from the URL by outcome (failed, partly met, passed) and judge,
  newest or lowest score first, 50 a page.
- **Code quality:** rated 1–5 by the repo's `AGENTS.md` and a careful review: tests for new
  pure logic, conventions, obvious bugs.

Each judge is versioned in `judges`; results keep the judge version and model, so a changed
rubric doesn't mix with older scores. Rules in `lib/judges.mjs`; the page is
`/evals/<project>/judges`, the Judges tab (#158; `/evals/<project>/evals` redirects to it).

## The app (Next.js)

- Server side only talks to InvokeDB (API key in env, never in the browser).
- Nav (#49): Work (the home page, `/`) · Evals (`/evals`) · How to read this.
- Evals pages, under `/evals`: All (every project in one sortable table) and, per project
  (`/evals/<project>`), its overview (runs, cost, pass rate), runs list and a run's trace
  (waterfall of spans), time to signal, and judges (scores by judge over time, worst cases). A
  Project menu on each switches project and keeps the tab. `/evals/replay` (#107) compares two
  replay labels (#86): per judge pass rate, checks, median cost, duration and turns, and per
  case both outcomes with what got worse.
- **Quiet projects stay full** (#166, `activity_window` in `lib/stats.mjs`): a project with no
  run in the chosen range (7, 30 or 90 days) shows the same range up to its last run, with a
  note ("No agent runs since Dec 23; showing the 30 days before then."), on its overview and
  time to signal; Evals' All uses each project's own window and marks it quiet. Work's Done
  shows a quiet board's last 10 done items, marked older.
- Readable without the jargon (#27): each project page opens with one line on what it answers,
  terms carry a tooltip with their definition, and `/about` (How to read this) explains the
  data and renders the glossary. Every definition lives in `lib/glossary.ts`.
- **Work** (`/`, #30, the home page since #49, read-only but for the owner's `agent` toggle, #39): every board of the owner (one per repo) in one table
  grouped Needs you / In Progress / Todo / Backlog / Done (#36, #160), from a copy in InvokeDB (#77,
  `board_items` + `board_sync`, refreshed from GitHub by `lib/boards-sync.mjs` on visits and
  by the Mac mini's pinger every minute; rules in `lib/boards.mjs`), with "Updated <n>s ago",
  a Refresh button and a refresh every 15 s while the tab is visible. Each open row has its pipeline stage (#50, `lib/pipeline-stage.mjs`),
  and a "Running now" strip lists the agent runs in progress, both from InvokeDB's copy of the
  live pipeline (#81, `live_pipeline`, written by the same refresh as the boards,
  `lib/live-copy.mjs`), else (no copy, or one over 3 minutes old) from the labels alone.
  The start of this app becoming the pipeline's console; the first write back to GitHub is
  the `agent` toggle (#39, below).
- **Sign in with GitHub** (#38): owner only (`OWNER_LOGIN`), an encrypted session cookie with
  the owner's token, so writes can act as them. Everyone else keeps the read-only view.
- **The `agent` toggle** (#39, `lib/label-toggle.mjs`, `app/work-actions.ts`,
  `components/agent-toggle.tsx`): for the signed-in owner, each open issue's Labels cell on
  Work has "+ agent" / "agent ×". A Server Action checks `session()` again and that the repo
  and number are an open issue in InvokeDB's copy of the boards (read, never refreshed by it),
  then adds or removes the label with the owner's token. No InvokeDB write: the row shows
  GitHub's answer at once and the copy catches up on its next refresh.
- **Create** (#45): the Agent panel's draft cards file Claude's draft issues with the owner's
  token, one at a time or all at once, optionally handed to the agents (`agent`).
- **Admin** (`/admin`, #79, owner only, from the account menu): the health of the pinger, the
  boards copy, the bridge, the hourly collect and the judges (rules in
  `lib/admin-health.mjs`). Read-only to start.
- A collector (a script, then a scheduled GitHub Action in this repo) pulls new runs since the
  last one, idempotent on `run_id`.
- Later: a tracing SDK (`POST /api/traces`) for other agents; an InvokeDB webhook on
  `eval_results` to alert when a pass rate drops.

## Needs from the owner

- A **read-write API key for all tables** on the personal InvokeDB account, in `.env.local`
  (gitignored), never committed or pasted into chat.
- The account's plan caps: traces are many rows and calls; mark the account internal in
  InvokeDB's admin area (no counted caps) or put it on Pro.
- An Anthropic API key for the judges (`.env.local` and the repo secrets; done 2026-11-29, the
  Console workspace `agent-evals` capped at $5 a month).
- For sign-in (#38): a GitHub OAuth App (callback
  `https://console.stevehetzel.com/auth/callback`) and `GITHUB_CLIENT_ID`,
  `GITHUB_CLIENT_SECRET`, `AUTH_SECRET` and `OWNER_LOGIN` in Vercel (README, "Signing in").
