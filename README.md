# agent-console

The console for a team of AI coding agents: what they're working on across every repo's board,
and how well they do it (evaluation, tracing and observability), with the data stored in
[InvokeDB](https://invokedb.com), "the database for you and your AI agents". It's the companion
to [agent-pipeline](https://github.com/stevehetzl/agent-pipeline), the reusable workflows the
agents run in. Until 2026-11-29 it was called agent-evals.

The agents it measures are real ones: the Claude agents that build InvokeDB itself, this repo
and more. They pick issues off a project board, open pull requests, revise after a Claude
review, repair failed CI and merge (see InvokeDB's `AGENTS.md`). agent-console collects those
runs as traces, scores them with LLM judges and shows how they're doing over time.

## What it does

- **Work:** every repo's Project board in one view (Todo, In Progress, Done), what needs the
  owner, each item's pipeline stage and the agent runs going now.
- **Agent tracing:** every agent run becomes a trace (`runs`) with its steps (`spans`): the
  workflow, the model, turns, tokens, cost, duration, errors.
- **Evaluation harness:** datasets of cases (`eval_cases`) run against an agent, with the results
  (`eval_results`) scored by code checks and an **LLM as a judge** (rubrics in `judges`).
- **Time to signal:** how long from a change until something says whether it worked (issue
  labelled → PR opened → CI → review verdict → merge → deploy → E2E).
- **Escaped defects:** how many merged agent PRs needed fixing afterwards, worked out from what
  happened in the 7 days after the merge (a bug fix, repair or security PR touching the same
  files, a revert, the issue reopened).
- **Observability dashboard:** a Next.js app with pass rates, cost, latency and time to signal
  over time, and failures grouped by step.
- **Ask about it:** the tables live in InvokeDB, so Claude Code can query them through
  InvokeDB's MCP server ("why did yesterday's runs fail?").

## Status

Early. See [`docs/PLAN.md`](docs/PLAN.md) and the issues.

## The app

**Live: https://console.stevehetzel.com** (Vercel; the old https://agent-evals-app.vercel.app works too; `main` deploys to production, each PR
gets a preview).

```sh
npm install
npm run dev        # http://localhost:3000
```

- **Work** (`/`, the home page, #30): every one of the owner's Project boards in one view, read-only but for the owner's `agent` toggle:
  one table like GitHub's table view, grouped (collapsibly) into **Needs you** (issues labelled
  `needs-owner`, `agent-stuck` or `you`, and open PRs labelled `needs-owner` or `hold`, each
  marked Ready to merge, In review, Changes requested or Checks failing, ready ones first), In Progress,
  Todo (by board, in board order) and Done (the last 14 days, newest first, 10 a page),
  with each item's project, pipeline stage, labels, PR and last update; filterable by board,
  with each board's counts above it. A **Running now** strip above it lists the agent runs in
  progress on every repo, read live from GitHub (#50, with `GITHUB_READ_TOKEN`). Changes are
  made on GitHub, except one: signed in, the owner can toggle the `agent` label on an open
  issue (#39, below).
- **Evals** (`/evals`, #49): every GitHub repo measured, in one table (its runs, cost, success
  and last run over 30 days, sortable by any column). A "Project" menu at the top of every
  Evals page switches to another project on the same tab, or back to All.
- **A project's overview** (`/evals/<project>`): its description, agent runs, cost, success rate and median run time for 7, 30 or 90
  days or all time; runs and cost per day; a table by agent.
- **Runs:** every agent job of the project, newest first, filtered by agent, outcome or PR.
- **A run:** its cost, turns, model and links, and its trace: the job's steps as a waterfall,
  with Claude's step marked.
- **Time to signal:** each agent PR from its issue's `agent` label to E2E passing after its
  deploy, in gaps (agent builds, CI, review, to merge, deploy, E2E): the median and p90 of each
  per day (per week past four weeks), which gap grew since the day or week before, and the
  slowest items. Below them, **escaped defects**: the escape rate (escaped / decided merged
  items) per day or week of the merge, and each escape with what fixed it (linked), its kind
  and the files they share.
- **Evals:** three LLM judges (Claude Haiku 5.5) score every finished agent PR: did it stay in
  its issue's **scope**, does it meet each **"Done when"** item (with a quote from the diff), and
  how good is the **code** by the repo's own `AGENTS.md`. Each judge's pass rate, its pass rate
  by week, the failed judgments with the judge's reasoning, and how often each judge agrees with
  hand labels, which keep the judges honest.
- **Agent** (the header's button, for the signed-in owner): a floating chat with Claude Code on
  the owner's Mac mini (`bridge/README.md`) that reads the repos and drafts issues. Every
  conversation is kept by the bridge, next to the Claude session it resumes: **Conversations**
  lists them (newest first) and opens and continues any of them, and a reload brings back the
  open one. A message sent while Claude works waits as pending and goes as the next turn; the
  message box grows with the text up to about 10 lines (#80). It feels like the Claude Code
  CLI (#84): Esc stops a turn, ↑ / ↓ in an empty box recall earlier messages, Claude's steps
  (`Read …`, `Grep …`) show between its text as they run, replies render as Markdown (never as
  HTML), and `/new`, `/resume` and `/clear` work in the box (typing `/` lists them).
- **Admin** (`/admin`, in the signed-in owner's account menu, #79): whether each part that keeps
  the console running is alive, read-only: the Mac mini's pinger (its last call, OK within 2
  min), the boards copy (when GitHub was last read, its rows, the last error), the bridge
  (asked for `/health` from the browser, like the Agent panel), the hourly collect (its last
  run and result, a skipped Collect step called out) and the judges (when they last judged,
  and this month's spend against the $5 cap).

- **About** (`/about`, linked from the header): what agent-console is, where the data
  comes from, how a project is added, and a glossary of every term. Each project page opens
  with one line on what it answers, and terms with a dotted underline show their definition on
  hover, focus or tap. The definitions live in one place, `lib/glossary.ts`.

It reads InvokeDB on the server only (the key is never sent to the browser).

### Signing in (#38)

The app is public and read-only. The owner can **Sign in** with GitHub (in the header) so the
app can act for them. The one write so far (#39): on Work, each open issue's Labels cell has
"+ agent" or "agent ×", which adds or removes the `agent` label on GitHub with the owner's own
token (handing the issue to the agents, or taking it back). The Server Action checks the
session again and that the issue is on the boards; it writes nothing to InvokeDB, and the row
shows the change at once while the copy of the boards catches up. Only the login in `OWNER_LOGIN` gets a session;
anyone else is sent back to Work with a short notice and keeps the read-only view. The session
is a cookie holding the login and the GitHub token, encrypted (AES-GCM, key from
`AUTH_SECRET`), httpOnly, Secure, SameSite=Lax, for 7 days. The token stays on the server.

| Env var                | What                                                          |
| ---------------------- | ------------------------------------------------------------- |
| `GITHUB_CLIENT_ID`     | the GitHub OAuth App's client ID                              |
| `GITHUB_CLIENT_SECRET` | its client secret                                             |
| `AUTH_SECRET`          | at least 32 characters, e.g. `openssl rand -base64 32`        |
| `OWNER_LOGIN`          | the one GitHub login that may sign in (default `stevehetzl`)  |

Without the first three, there's no Sign in link and the app works as before. One-time setup:

1. GitHub → Settings → Developer settings → **OAuth Apps** → New: homepage
   `https://console.stevehetzel.com`, callback URL
   `https://console.stevehetzel.com/auth/callback`. Generate a client secret. Sign in on
   that host: the `redirect_uri` is built from the request's host, and GitHub refuses one
   from the old `agent-evals-app.vercel.app`.
2. In the Vercel project `agent-console` (Settings → Environment Variables, Production): the four
   vars above, then redeploy. Previews have other hosts, which the OAuth App's callback won't
   accept, so leave them out of Preview.
3. Locally: a second OAuth App with callback `http://localhost:3000/auth/callback` and its
   vars in `.env.local`.

## Setup

Put `INVOKEDB_API_KEY` (a read-write key for all tables) in `.env.local`, then make the tables:

```sh
node scripts/setup-tables.mjs --dry-run   # what it would make
node scripts/setup-tables.mjs             # make missing tables and columns (never drops)
```

The schema is `lib/schema.mjs`; the app imports it too.

## Collecting

```sh
node scripts/projects.mjs list
node scripts/projects.mjs add my-app --repo me/my-app --workflows claude,review \
    [--agent-pr-label agent-pr] [--ci ci] [--deploy cd] [--e2e e2e] [--dry-run]
npm run collect -- --dry-run --limit 10   # read GitHub, build rows, write nothing
npm run collect [-- --project my-app]     # a project's first run backfills it; later runs add only new data
npm test                                  # unit tests (node:test, no dependencies)
```

For each active project, the collector reads its repo with `GITHUB_TOKEN` or your `gh` login:
every job of its agent workflows whose `claude-code-action` step ran becomes a `runs` row with
its `spans` (the job, its steps, the Claude step as `llm`), and, when the project has an agent
PR label, every PR with that label a `work_items` row with its time-to-signal timestamps and,
7 days after its merge, whether it escaped.

The collector doesn't read the Project boards. The Work page shows a copy of them in
InvokeDB (#77: `board_items`, and `board_sync` for when it was read), which the app refreshes
itself: every open board of the projects' owners in board order plus their open PRs labelled
`needs-owner` or `hold`, read from GitHub and written only where something changed. A visit
refreshes a copy older than 15 s in the background (and one older than 2 minutes first), and
the Mac mini's pinger calls `POST /api/boards/refresh` every minute so it's current when
nobody is looking:

```sh
# in .env.local: BOARDS_REFRESH_SECRET=<the same value as in Vercel>
pm2 start scripts/boards-pinger.mjs --name console-pinger && pm2 save
```

Refreshing needs, in Vercel's env vars, `GITHUB_READ_TOKEN` (a classic token with `repo` and
`read:project`), `INVOKEDB_BOARDS_KEY` (an InvokeDB key, read-write on `board_items` and
`board_sync` only) and `BOARDS_REFRESH_SECRET` (32+ random characters, for the pinger).
Without them Work shows the copy it has.

**In the terminal** (#83), the same view from the copy, no browser and no GitHub calls (reads
`INVOKEDB_API_KEY` from `.env.local`): when the copy was read (with a warning past 10 minutes:
the pinger may be down), Needs you, In Progress and each board's next Todo items (`(queued)`
when labelled `agent`), each as `repo#number title [labels]`.

```sh
npm run status                  # Needs you, In Progress, the next 5 Todo per board
npm run status -- --board 2     # one board
npm run status -- --all         # every Todo item
npm run status -- --json        # the same, as JSON
```

**Every hour**, `.github/workflows/collect.yml` runs the same collector in GitHub Actions (also
by hand: Actions → Collect → Run workflow, optionally for one project). It needs the repo
secrets `INVOKEDB_API_KEY` (read-write, all tables) and `INVOKEDB_BASE`; without them it
notes that and stops.

## Judging

```sh
npm run judge -- --dry-run --limit 5      # build the prompts, print their sizes, call nothing
npm run judge [-- --project my-app] [-- --pr 424] [-- --limit 20]
npm run judge -- --sample-labels 15       # add 15 PRs to the labels table for hand labels
```

Needs `ANTHROPIC_API_KEY` in `.env.local` (and as a repo secret for the hourly run, which
judges up to 20 new PRs after collecting). Each judge reads the PR's issue, the repo owner's
comments on it, the PR's description and diff (and, for code quality, the repo's `AGENTS.md`
at the PR's base) and answers in a fixed JSON shape. A PR is judged once per judge version:
change a rubric in `lib/judges.mjs`, bump its `version`, and the next run judges every PR again
at that version. To check the judges, fill in `passed` (1 or 0) on the `labels` rows in
InvokeDB; the Evals page shows each judge's agreement with you.

### Escaped defects: the rules and their limits

A merged agent PR **escaped** if, within 7 days of its merge (rules in `lib/escapes.mjs`):

- a follow-up PR merged that changes at least one of the same files (lockfiles, `docs/` and
  `*.md` don't count) and closes an issue labelled `bug` (`fix`), is a repair PR (a
  `claude/fix-*` branch, or a PR a `repair` agent run opened; a repair of a PR's own CI
  before its merge doesn't count: `repair`), or is a
  `security/codeql-*` PR (`security`);
- a PR titled `Revert "…"` naming it merged (`revert`);
- its issue was reopened (`reopened`).

Dependabot and `deps/*` PRs never count, and neither do follow-ups to a PR that changed only
docs. `escaped` stays empty until the 7 days have passed, then it's 1 (with the earliest
escape's PR, kind and shared files) or 0, and doesn't change. Limits: the file overlap is a
heuristic (an unrelated bug in a busy file counts; a fix made in another file doesn't), and the
rules only see what the repo records: a defect nobody labelled `bug`, reverted or reopened an
issue for is missed. The page shows the evidence so a person can judge each escape.
