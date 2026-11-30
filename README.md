# <img src="app/icon.svg" alt="" width="40" align="top"> agent-console

**The console for a team of AI coding agents:** what they're working on across every repo, and
how well they do it. Live at **https://console.stevehetzel.com**.

The agents are real. Claude agents running in GitHub Actions, through
[agent-pipeline](https://github.com/stevehetzl/agent-pipeline), pick issues off a project
board, open pull requests, get reviewed by another Claude, fix what the review finds, repair
failed CI and merge. They build [InvokeDB](https://invokedb.com), this repo and more.
agent-console collects every one of those runs and answers three questions:

- **What's happening?** Every board in one view, what needs a person, and which agents are
  working right now.
- **How well are the agents doing?** Traces of every run, cost and success rates, time to
  signal, defects that escaped, and LLM judges that score each pull request.
- **What should they do next?** A chat with Claude that reads the repos and drafts issues for
  the agents.

Its data lives in InvokeDB, "the database for you and your AI agents", so the console is also
a working showcase of the product it measures. (Called agent-evals until 2026-11-29.)

## Screenshots

### Work: every board in one view

![Work: Running now, the board counts, Needs you and In Progress](docs/screenshots/work.webp)

The home page. **Running now** lists the agent runs going this minute (here, the review of
#91). Below it, every repo's project board in one table: **Needs you** first (PRs held for the
owner, each with its state, such as Ready to merge or Changes requested, and issues labelled
for a person), then In Progress, Todo and Done. Each row shows its **pipeline stage**
(Queued, Implementing, In review, Waiting on owner…), its labels and its PR. It's read from a
copy of the boards kept in InvokeDB and refreshed every minute, so it loads fast.

### Evals: how a project's agents are doing

![A project's overview: agent runs, cost, success rate, median run, runs and cost per day, and a table by agent](docs/screenshots/evals.webp)

One project's overview (InvokeDB here, over 30 days): **646 agent runs**, their cost, a 95%
success rate and the median run time, then runs and cost per day by agent and a table by
agent. Cost is what the same tokens would cost on the Claude API, not a bill: the agents run
on a Claude subscription. The other tabs are **Runs** (every run, each opening as a trace
waterfall of its steps), **Time to signal** (from issue to merged and deployed, gap by gap,
plus escaped defects) and **Evals** (the LLM judges' scores and how often they agree with
hand labels).

### The Agent panel: planning work with Claude

<img src="docs/screenshots/agent-panel.png" alt="The Agent panel: a floating chat, &quot;What should get done?&quot;" width="437">

For the signed-in owner, the header's **Agent** button opens a chat with Claude Code running
on the owner's Mac mini. Describe a change in any repo; Claude reads the code and the open
issues, asks what it needs, and drafts issues for the agents. It only plans: it can read the
repos but never edits code. It feels like the Claude Code CLI: conversations are kept and can
be resumed, messages queue while Claude works, Esc stops a turn, ↑/↓ recall history, Claude's
steps show as they run, and `/new`, `/resume` and `/clear` work in the box.

## How it works

```
GitHub (boards, PRs, Actions logs) ──► collector (hourly) ──► InvokeDB tables ──► Next.js app (Vercel)
        │                                                          ▲
        └──────► board refresh (every minute, from the Mac mini) ──┘

Agent panel (browser) ──► bridge on the Mac mini (Tailscale only) ──► claude -p, read-only tools
```

- **The collector** (`npm run collect`, hourly in Actions) turns every agent job into a trace
  (`runs` and `spans`: workflow, model, turns, tokens, cost, duration, errors) and every
  agent PR into a `work_items` row with its time-to-signal timestamps.
- **The judges** (`npm run judge`, Claude Haiku 5.5 on the Claude API) score each finished
  agent PR on three rubrics: did it stay in its issue's **scope**, does it meet each **"Done
  when"** item, and how good is the **code** by the repo's own `AGENTS.md`. Hand labels
  measure how often each judge agrees with a person.
- **The boards copy** keeps Work fast: the boards, the agent runs going now and the open PRs
  (`board_items`, `live_pipeline`) are copied into InvokeDB, so a Work load makes no GitHub
  call. A visit refreshes a copy over 15 s old in the background, and a small pinger on the
  Mac mini triggers a refresh every minute, so it's current when nobody is looking.
- **The bridge** (`bridge/`) runs Claude Code on the Mac mini for the Agent panel, reachable
  only over the owner's Tailscale and with read-only tools.

## What's built

| | |
| --- | --- |
| **Work** | Every board, Needs you, pipeline stages, Running now, Done paged 10 at a time, and for the owner "+ agent" / "agent ×" on each open issue to queue it for the agents |
| **Agent tracing** | Every run as a trace with a step waterfall |
| **Observability** | Runs, cost, success and run time per project and per agent, over time |
| **Time to signal** | Issue → PR → CI → review → merge → deploy → E2E, median and p90 per gap |
| **Escaped defects** | Merged agent PRs that needed fixing within 7 days, with the evidence |
| **LLM as a judge** | Three versioned rubrics, pass rates, failures with reasoning, agreement with hand labels |
| **Agent panel** | Plans work with Claude, CLI-style, with saved conversations; files the drafted issues across repos in one click, optionally handed to the agents |
| **Admin** | Whether the pinger, bridge, boards copy, collect and judges are alive |
| **In the terminal** | `npm run status`: the Work view for a CLI session |
| **Deploy checks** | A Playwright test after every Vercel deploy; a failed deploy or test reported with its build log |

**Coming:** a replay harness
([#86](https://github.com/stevehetzl/agent-console/issues/86)) that re-runs a fixed set of past
issues under a candidate model, prompt or pipeline change and compares the judges' scores,
cost and time with the current setup, before the change ships.

## Running it

```sh
npm install
npm run dev        # http://localhost:3000
npm test           # unit tests (node:test)
```

Put `INVOKEDB_BASE` and `INVOKEDB_API_KEY` (read-write, all tables) in `.env.local`, then make
the tables (`lib/schema.mjs` is the schema; the script only ever adds):

```sh
node scripts/setup-tables.mjs --dry-run && node scripts/setup-tables.mjs
```

### Day to day

```sh
node scripts/projects.mjs add my-app --repo me/my-app --workflows claude,review   # measure a repo
npm run collect [-- --project my-app]          # read new runs and PRs into InvokeDB
npm run judge [-- --limit 20]                  # judge finished agent PRs (needs ANTHROPIC_API_KEY)
npm run judge -- --sample-labels 15            # add PRs for hand labels (fill `passed` in InvokeDB)
npm run status [-- --board 2 | --all | --json] # Needs you, In Progress, the next Todo items
```

### Replaying cases

Before a `v1` move that changes behaviour, a model switch or a big Claude Code release, replay a
dataset's cases (`eval_cases`) in the private `stevehetzl/pipeline-sandbox` under the candidate
agent-pipeline ref (and model), by hand:

```sh
npm run replay -- --dataset replay-v1 --label <name> --ref <agent-pipeline ref> \
  [--model <id>] [--case <case id>] [--timeout <minutes>] --dry-run   # print the plan first
npm run replay -- --dataset replay-v1 --label <name> --ref <ref>       # then replay
```

Each case, one at a time, gets a branch `replay/<label>/<case>` in the sandbox (the source repo's
tree at the case's base commit as one fresh commit, without its workflows or `.env*` files, with
the sandbox's workflows calling agent-pipeline at `--ref`), an issue there with a
`replay:<label>:<case>` marker line, and `implement.yml` dispatched on that branch; the runner
waits for implement and the review, and prints a line per case. Nothing is pushed to or opened
in the source repos. Pushing workflow files needs a token with the **`workflow` scope**: run it
with the owner's `gh` (`gh auth refresh -s workflow`). A label is used once: a case whose branch
exists is skipped.

`.github/workflows/collect.yml` collects and judges every hour; the Mac mini also starts it
each hour, since GitHub's schedule skips runs. The board pinger runs on the Mac mini too:

```sh
# .env.local: BOARDS_REFRESH_SECRET=<the same value as in Vercel>
pm2 start scripts/boards-pinger.mjs --name console-pinger && pm2 save
```

### After each deploy (#18)

`.github/workflows/e2e.yml` runs on every Vercel deploy's status. A successful deploy gets the
Playwright test in `e2e/` (production at https://console.stevehetzel.com, a PR's preview at
its own URL): the main pages load with data and no console errors. A failed deploy, or a
failed test, is reported with the Vercel build log: an issue labelled `bug` for production
(later failures comment on it), a comment on the PR for a preview, and a Telegram message.

```sh
npx playwright install chromium
npm run e2e                                      # against production
E2E_BASE_URL=http://localhost:3000 npm run e2e   # or any other deploy
```

Its repo secrets are each optional (without one, that part is skipped with a notice):
`VERCEL_AUTOMATION_BYPASS_SECRET` (Vercel → Settings → Deployment Protection → Protection
Bypass for Automation, to test previews), `VERCEL_TOKEN` (scope `steve-cfd0`, for the build
log), and `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` (the report).

### Configuration (Vercel)

| Env var | What |
| --- | --- |
| `INVOKEDB_API_KEY`, `INVOKEDB_BASE` | A **read-only** InvokeDB key: the app only reads |
| `INVOKEDB_BOARDS_KEY` | Read-write on the boards copy's tables only (`board_items`, `board_sync`, `live_pipeline`) |
| `GITHUB_READ_TOKEN` | A classic token with `repo` and `read:project`, to refresh the copy |
| `BOARDS_REFRESH_SECRET` | 32+ random characters, the pinger's bearer secret |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `AUTH_SECRET`, `OWNER_LOGIN` | Sign in with GitHub, owner only (below) |
| `NEXT_PUBLIC_BRIDGE_URL` | The bridge's Tailscale address, for the Agent panel |

Keys and tokens stay on the server; nothing secret is `NEXT_PUBLIC_*`.

**Signing in:** the app is public and read-only. Only `OWNER_LOGIN` can sign in (GitHub OAuth;
an encrypted, httpOnly session cookie for 7 days), which turns on the Agent panel, the `agent`
toggle on Work (it labels issues with the owner's token) and Admin.
Set up a GitHub OAuth App with the callback `https://console.stevehetzel.com/auth/callback`
(and a second one with `http://localhost:3000/auth/callback` for local use), and put the four
sign-in vars in Vercel's Production environment.

## More

- [`AGENTS.md`](AGENTS.md): how everything works in detail (the rules for stages, escapes,
  judges, the boards copy, the bridge), for people and agents changing this repo.
- [`docs/PLAN.md`](docs/PLAN.md): the design. [`bridge/README.md`](bridge/README.md): the
  bridge and its security.
- [About](https://console.stevehetzel.com/about): the glossary of every term the app uses.
