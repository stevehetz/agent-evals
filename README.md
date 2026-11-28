# agent-evals

Evaluation, tracing and observability for AI agents, with the data stored in
[InvokeDB](https://invokedb.com), "the database for you and your AI agents".

The first agent it measures is a real one: the Claude agents that build InvokeDB itself. They
pick issues off a project board, open pull requests, revise after a Claude review, repair failed
CI and merge (see InvokeDB's `AGENTS.md`). agent-evals collects those runs as traces, scores them
with an LLM judge and shows how they're doing over time.

## What it does

- **Agent tracing:** every agent run becomes a trace (`runs`) with its steps (`spans`): the
  workflow, the model, turns, tokens, cost, duration, errors.
- **Evaluation harness:** datasets of cases (`eval_cases`) run against an agent, with the results
  (`eval_results`) scored by code checks and an **LLM as a judge** (rubrics in `judges`).
- **Time to signal:** how long from a change until something says whether it worked (issue
  labelled → PR opened → CI → review verdict → merge → deploy → E2E).
- **Observability dashboard:** a Next.js app with pass rates, cost, latency and time to signal
  over time, and failures grouped by step.
- **Ask about it:** the tables live in InvokeDB, so Claude Code can query them through
  InvokeDB's MCP server ("why did yesterday's runs fail?").

## Status

Early. See [`docs/PLAN.md`](docs/PLAN.md) and the issues.

## The app

**Live: https://agent-evals-flax.vercel.app** (Vercel; `main` deploys to production, each PR
gets a preview).

```sh
npm install
npm run dev        # http://localhost:3000
```

- **Overview:** agent runs, cost, success rate and median run time for 7, 30 or 90 days or all
  time; runs and cost per day; a table by agent.
- **Runs:** every agent job, newest first, filtered by agent, outcome or PR.
- **A run:** its cost, turns, model and links, and its trace: the job's steps as a waterfall,
  with Claude's step marked.

It reads InvokeDB on the server only (the key is never sent to the browser).

## Setup

Put `INVOKEDB_API_KEY` (a read-write key for all tables) in `.env.local`, then make the tables:

```sh
node scripts/setup-tables.mjs --dry-run   # what it would make
node scripts/setup-tables.mjs             # make missing tables and columns (never drops)
```

The schema is `lib/schema.mjs`; the app imports it too.

## Collecting

```sh
npm run collect -- --dry-run --limit 10   # read GitHub, build rows, write nothing
npm run collect                           # first run backfills; later runs add only new data
npm test                                  # unit tests (node:test, no dependencies)
```

The collector reads `stevehetz/invokedb` with `GITHUB_TOKEN` or your `gh` login: every agent
job (a job whose `claude-code-action` step ran) of the agent workflows becomes a `runs` row with
its `spans` (the job, its steps, the Claude step as `llm`), and every `agent-pr` PR a
`work_items` row with its time-to-signal timestamps.
