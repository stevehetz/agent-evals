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

Planning. See [`docs/PLAN.md`](docs/PLAN.md) and the issues.
