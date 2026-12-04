# AGENTS.md

Instructions for coding agents in this repo. `README.md` says what it is; `docs/PLAN.md` has the
design (data sources, tables, judges, app pages). Keep both current.

## What this is

agent-console (called agent-evals until 2026-11-29; the GitHub URLs redirect): the console for
the agents that run on [agent-pipeline](https://github.com/stevehetzl/agent-pipeline): the
work on every board (Work), and agent evaluation, tracing, LLM-as-a-judge, time to signal and
an observability dashboard. Its own project slug is `agent-console` (`/p/agent-evals/*`
and `/evals/agent-evals/*` redirect). Names that stay `agent-evals` belong to other services: the old
`agent-evals-app.vercel.app` domain (still attached), the read-only key `agent-evals-vercel`,
and the Anthropic Console workspace. The data lives in **InvokeDB** (https://invokedb.com, the owner's own product, repo
`stevehetzl/invoke-db`, checked out at `~/dev/invokedb`) in the owner's personal account.

**Projects** (#11, shown under Evals since #49): each project is a GitHub repo whose agents are Claude Code in GitHub Actions
(a row of the `projects` table: slug, repo, which workflows are agents, the agent PR label, and
the CI/deploy/E2E workflows for time to signal). The first is `invokedb`, InvokeDB's own agent
pipeline. Every row of `runs`, `work_items`, `eval_cases` and `eval_results` carries its
`project`; spans join through `run_id`. Status: tables (#1), collector (#2), app (#3),
projects (#11), time to signal (#4), escaped defects (#15) and the LLM judges (#5) are built.

- **Add a project:** `node scripts/projects.mjs add <slug> --repo owner/name --workflows a,b`
  (plus `--agent-pr-label`, `--ci`, `--deploy`, `--e2e` if the repo has them), then
  `npm run collect`. Change or turn one off (`active` 0) in its InvokeDB row.
- Without `agent_pr_label`, a project has runs but no work items. The work-item rules
  (`lib/signal.mjs`: the `agent` label on the issue, `review-ok`/`review-changes`) are InvokeDB's
  conventions; another repo's may need options there.
- **Escaped defects** (#15, `lib/escapes.mjs`, the one place for the rules): a merged agent PR
  escaped if, within 7 days of its merge, a follow-up PR merged that closes a `bug` issue
  (`fix`), is a repair PR (`claude/fix-*`, or a PR a `repair` run opened, i.e. the run started
  before it; a repair of a PR's own CI before its merge doesn't count: `repair`) or a
  `security/codeql-*` PR (`security`), and (#167, rule `v2`) either **names** it (`names_pr`:
  `#<pr>`, `<repo>#<pr>` or its URL, or the same for its issue, in the follow-up's title, body
  or a closing issue's body) or **rewrites its lines** (`rewritten_lines`: a line the follow-up
  removes or changes is one the PR added, from both PRs' `patch` in `GET /pulls/{n}/files`,
  matched trimmed in the same file or its old name; blank, punctuation-only and under-8-character
  lines, lockfiles, `docs/`, `*.md`, test files and `scripts/*smoke*` don't count, and a file
  without a patch matches nothing). A shared file alone no longer counts. Or a `Revert "…"` PR
  naming it merged (`revert`); or its issue was reopened (`reopened`). Dependabot and `deps/*`
  PRs never count, nor follow-ups to a PR that changed only uncounted files.
  `work_items.escaped` is null until the 7 days have passed, then 1 (with `escaped_by`,
  `escape_kind`, `escape_files`, `escape_note`: `named` or the matched lines, cut to 200
  characters; the earliest escape) or 0, with `escape_rule` (`ESCAPE_RULE`). **Change the rule
  → bump `ESCAPE_RULE`**: the collector decides rows of another rule (or none) again
  (`stale_decisions`, newest merge first, `REDECIDE_PER_RUN` a project and run), writing every
  field (`redecided_fields`: '' and `escaped_by` 0 clear the old evidence), and the Time to
  signal page says how many are still to redo. Otherwise a decision never changes.
  The collector asks InvokeDB which rows are still undecided (its `empty` filter on `escaped`,
  `undecided_prs`, #137) rather than trusting how an empty number cell reads back, and writes a
  decided escape over them (`work_item_changes`); its log says how many it decided.
  Limits: content matching is a heuristic (a common line can match, a fix elsewhere doesn't),
  and it only sees what the repo records (labels, branch names, titles, bodies, patches).
- **LLM judges** (#5, `lib/judges.mjs`, the one place for the rubrics): three judges score each
  finished (merged or closed) agent PR: **scope** (stayed inside its issue: in scope 1, minor
  extras 0.5, out of scope 0, fails only on out of scope), **done_when** (each "Done when" item
  met, partly, not met or can't tell; the score is over the decidable items, and since v2,
  #162, it fails only when an item is not met) and **quality** (rated 1–5 by the repo's `AGENTS.md` at
  the PR's base and a careful review; passes at 3). A judge reads the issue, the repo owner's
  comments on it, the PR's description and its diff (lockfiles, binary files and anything past
  `DIFF_BUDGET` are listed by name, never silently cut); never the Claude review's comments,
  so it's independent of the pipeline it measures. The done_when judge also gets (#162,
  `uses.checks`) the facts a diff can't show: in `<ci>` how the project's `ci_workflow` ended
  on the PR's last commit (`ci_conclusion`, `ci_text`; an item about checks passing is met or
  not met from it) and in `<review>` the review's label alone (`review_text`); an item needing
  a live service, a browser or production stays can't tell, and "unverified at runtime" is
  never partly. The Judges page (`lib/eval-stats.mjs` `judgment_kind`, the one rule for the
  list and the counts) calls a judgment **failed** only on an outright failure (`passed` 0),
  **partly met** (amber badge) when it passed with a done_when item only partly met, else
  **passed**. Its one **Judgments** list (#168, `judgments_query`, `judgments_view`,
  `judgments_search`) shows every judgment of the current versions, filtered by links that
  set the URL (`?outcome=all|failed|partly|passed&judge=<judge>&sort=newest|lowest&page=<n>`,
  defaults left out), each option with its count (an outcome's under the chosen judge, a
  judge's under the chosen outcome; unscored ones only under All), newest merge first, 50 a
  page (`JUDGMENTS_SHOWN`); each tile's "N of M passed" links to its judge, "N failed" to its
  failures. Owner's decision: **Claude Haiku 5.5**
  (`JUDGE_MODEL`) on the Claude API with `ANTHROPIC_API_KEY` (an Anthropic Console workspace
  `agent-evals` capped at $5 a month), structured outputs, about $0.007 a PR for all three.
  `npm run judge` (`scripts/judge.mjs`: `--project`, `--pr`, `--limit`, `--dry-run`) judges
  what's pending; the hourly Collect workflow runs it with `--limit 20`. A result's id carries
  the judge's version (`project:pr:<n>:<judge>:v<version>`): **change a rubric or its scoring
  → bump its `version`**, and every PR is judged again at the new version while the page shows
  only the current one. A PR the judge can't judge (no issue, no checklist), one the model
  declined, and any answer that came back unusable (cut off, not JSON, breaking the rules) get
  a row with no score (and the call's cost), so a PR is never paid for twice at one version;
  only API and GitHub errors, which cost nothing, are retried next run. `lib/anthropic.mjs` is the only
  place the SDK is used; tests never call the model. **InvokeDB refuses a string cell over
  2,000 characters**: `fit_details` shortens a judge's quotes (and only then drops list
  entries, counted in `omitted`) so `details` fits, and `reasoning` is clipped.
- **Seeding a replay dataset** (#108; `scripts/seed-replay.mjs`): `node scripts/seed-replay.mjs
  [--dataset replay-v1] [--project agent-console] [--n 10] [--dry-run]` picks ~10 cases with
  `replay_candidates` + `pick_cases` (only ones with a base commit) and writes `case_row`s, with
  the dataset in the case id, to `eval_cases`. It refuses a dataset that already has cases (a
  dataset is fixed once replays ran against it; seed a new one). Needs the read-write key.
- **The replay runner** (#105, part of #86; `scripts/replay.mjs`, its pure rules in
  `lib/replay.mjs`): `npm run replay -- --dataset replay-v1 --label <name> --ref <agent-pipeline
  ref> [--model <id>] [--case <case id>] [--timeout <min>] [--dry-run]`, run by hand by the
  owner (before a `v1` move that changes behaviour, a model switch, after a big Claude Code
  release; not scheduled). It reads the dataset's `eval_cases` (the read-only key is enough)
  and, per case in turn, pushes the source tree at the case's base commit (`read_case`: the
  full sha) as one fresh commit to `replay/<label>/<case>` (`replay_branch`) in
  `stevehetzl/pipeline-sandbox` (`SANDBOX_REPO`, private), leaving out the source's workflows
  and every `.env*` file (`dropped_paths`) and putting in the sandbox's own workflows with each
  `stevehetzl/agent-pipeline/...@v1` on `--ref` and, where the reusable workflow at that ref
  declares a `model` input (`declares_input`), `model:` set (`rewrite_callers`); opens the
  case's issue there (`replay_issue`, ending with the `replay:<label>:<case>` marker in a code
  span, so the case id doesn't mention the source issue); dispatches `implement.yml` on the
  branch (a dispatched workflow runs the branch's own workflow files); waits for it, finds its
  PR (`pr_for_issue`) and waits for its review (`review_verdict`); prints a line per case
  (`case_line`). A case whose branch exists is skipped (a label is used once). It never pushes
  to or opens anything in a source repo. Pushing workflow files needs a token with the
  **`workflow` scope** (the owner's `gh`); agents can't reach the sandbox, so they only use
  `--dry-run`, which prints every step and writes nothing.
- **Replays collected and judged** (#106; `REPLAY_PROJECT` in `lib/projects.mjs`, the rules in
  `lib/replay.mjs`): the sandbox is the project **`replay`** (a `projects` row the owner adds,
  #108, with `agent_pr_label` and `ci_workflow` so it gets work items and checks). The
  collector reads each sandbox issue's marker (`parse_marker`, `markers_of` in
  `lib/collect.mjs`) and puts `replay_label` and `case_id` on its runs and PR's `work_items`
  row (`replay_fields`), with `checks` (its first finished CI run passed: `checks_passed`),
  `num_turns` and `duration_ms` over its runs (`case_totals`; `cost_usd` as for any PR); no
  escapes, and merged or closed it's final. `npm run judge` judges only marked PRs there,
  once merged, closed, stuck or held, against the issue without its marker (`strip_marker`),
  with the same prompts; a result's id is `replay:<label>:<case id>:<judge>:v<n>`
  (`replay_result_id`, `item_result_id`) and it carries `replay_label` and `case_id`.
  `case_outcomes` turns the project's rows into `compare_labels`' input. Replays stay apart:
  their rows are all under project `replay`, the Evals All table leaves it out, Work leaves out
  the sandbox's items and PRs (`is_sandbox_row`).
- **The comparison page** (#107, `app/evals/replay/page.tsx`, linked from Evals; its rules in
  `lib/replay.mjs`): `/evals/replay?a=<label>&b=<label>` (a static segment, so it takes the
  `replay` project's overview; its other tabs stay) compares two labels: a column each with
  every judge's pass rate, checks passed and the median cost, duration and turns, then per
  case both outcomes with the case's reference PR (`case_refs`, from `eval_cases`, read across
  projects) and each replay PR in the sandbox (`replay_prs`), a case that got worse
  highlighted with what it lost (`compare_labels`). Labels come newest first
  (`replay_labels`); by default (`default_labels`) B is the newest and A the newest
  **baseline**, a label named `v1` or `v1<sep>…` (`is_baseline`: the rows don't keep the
  runner's `--ref`, so name baseline replays `v1-<date>`), else the next newest. With no
  replays it says how to run one.
- **Work** (#30, `lib/boards.mjs`, the one place for its rules) shows **a copy of the boards
  kept in InvokeDB** (#77, owner's call 2026-11-29: reading GitHub on each load took ~6 s,
  and Vercel's cache isn't shared between instances). `lib/boards-fetch.mjs`
  `fetch_board_items(gh, owners)` reads every open Project board of the projects' repo owners
  (`board_owners()`, else `OWNER_LOGIN`), in board order, plus their open PRs labelled
  `needs-owner` or `hold`, as the rows `board_item_row` / `needs_owner_pr_row` make.
  `lib/boards-sync.mjs` `refresh_boards` writes only what changed (`diff_rows`; a read with
  no board items never wipes the copy, `can_replace`) into **`board_items`**, and the time of
  the read into the one **`board_sync`** row, which is also the lock (one refresh at a time;
  one older than `LOCK_MS` died; InvokeDB has no conditional update, so a refresh stamps it,
  waits `LOCK_SETTLE_MS` and stands down if another stamped it after; for two stamped in the
  same millisecond, inserts skip items already stored and `one_per_item` hides a duplicate
  until the next refresh removes it) and records the pinger's last call (`pinged_at`) and the last
  error. `lib/data.ts` `board_items()` reads the copy (not cached: ~0.2 s, the same on every
  instance); by `copy_state`, a copy older than 15 s is refreshed after the response
  (`after`), and one older than 2 min (or none) is refreshed first. **`/api/boards/refresh`**
  (POST, `Authorization: Bearer <BOARDS_REFRESH_SECRET>`) refreshes even a fresh copy: the
  **Mac mini's pinger** (`scripts/boards-pinger.mjs`, pm2 `console-pinger`) calls it every
  minute, so the copy stays current with nobody looking. Refreshing needs
  **`GITHUB_READ_TOKEN`** (below, shared with #50) and **`INVOKEDB_BOARDS_KEY`** (an InvokeDB
  key, read-write on `board_items`, `board_sync` and `live_pipeline` only) in Vercel; without them Work shows
  the copy it has, and a card when there's none. A GitHub error, a token without access or a
  rate limit (`boards_error_kind`) shows a card only when there's no copy to show; other pages
  don't read boards. A failed read of the copy (#154: InvokeDB restarting for a deploy; its
  client marks its errors `service: 'invokedb'`, `invokedb_error`, so the card names InvokeDB,
  not GitHub) is tried once more after a second (`retry_once`, `lib/refresh-failure.mjs`); if
  it still fails during a refresh, `components/keep-boards.tsx` keeps the boards already on
  screen with a note in the "Updated" line (`refresh_note`) until the next good refresh, and
  shows the card only with nothing to show yet (`what_to_show`). Above the table `components/live-refresh.tsx` says
  "Updated <n>s ago" (when GitHub was read), has a Refresh button (`router.refresh()`) and
  refreshes by itself every 15 s while the tab is visible. Columns: closed/merged or a Status
  naming done → Done (shown for 14 days; a board with none in 14 days shows its last
  `QUIET_DONE_SHOWN`, 10, marked `older`, #166), a Status naming progress → In Progress, an open item whose Status names backlog → Backlog (#160: on
  the board, not planned yet), else Todo.
  Needs you: open items labelled `needs-owner`, `agent-stuck` or `you`, and open PRs labelled
  `hold` (#65); Backlog outranks `you` (#160: a Backlog issue labelled only `you` stays in
  Backlog). Each PR there labelled `needs-owner` or `hold` shows, in place of its stage,
  where it stands (`owner_pr_state`, from its live labels, CI and mergeable state): CI failed →
  Checks failing, conflicts with its base → Conflicts (#175: GitHub's `mergeable`, which the
  live copy reads per open PR labelled `hold` or `needs-owner` into `live_pipeline.mergeable`;
  unknown, while GitHub computes it or without the copy, changes nothing),
  `review-changes` → Changes requested, `review-ok` with CI passed (or unknown) → Ready to
  merge, else In review; Ready to merge sorts first (`work_view`'s `owner_state`, the live
  one in Work and `npm run status`). Such a PR, on no board, takes its repo's
  home board (#143, `home_boards`: the board with most of the repo's items) for its Project
  name and board filter; a repo on no board shows its short name, under All only. The page (#36) is one
  table grouped Needs you / In Progress / Todo / Backlog / Done (an item in Needs you isn't repeated;
  Done newest first, 10 a page: `?done=<n>`, Newer / Older, `page_of`, #75), labels coloured by `label_tone`.
  Each group collapses, and which are open is remembered in this browser (#132,
  `components/work-group.tsx`, its rules `lib/work-groups.mjs`: localStorage `work-groups`,
  `{ [group]: boolean }`, shared by every board; rendered open, the saved state applied on
  mount, kept through the 15 s refresh; nothing saved or no storage, each group's default,
  #144: Done and Backlog (#160) closed, the rest open, and Done open on its later pages so a pager link lands on it). It's read-only
  (owner's call, 2026-11-29) but for one write, the owner's `agent` toggle (#39, below); this
  app is meant to become the pipeline's console.
- **The `agent` toggle** (#39, `lib/label-toggle.mjs`, the one place for its rules; the Server
  Action `app/work-actions.ts`; `components/agent-toggle.tsx`): the app's only write. Signed in
  as the owner, each open issue's Labels cell (not PRs, not drafts, `can_toggle`) has
  "+ agent" or "agent ×" (the toggle replaces the `agent` badge). The action calls `session()`
  again, checks (`check_toggle`) that the repo and number are an open issue in InvokeDB's copy
  of the boards (`board_copy_rows()`: read with the read-only key, never refreshed, so a
  forged repo is refused and nothing is written to InvokeDB), then adds or removes the label
  with the session's token (`label_request`; a 404 on removal saying "Label does not exist" means it's already gone; any other 404 is a
  refusal). A
  failure (`label_error`) shows a short message on the row and changes nothing. GitHub's answer
  shows at once (the row's toggles share it, `shown_has`) until the copy agrees, at most
  `PENDING_MS`. Signed out or as anyone else, no toggle shows.
- **Pipeline stage and Running now** (#50, `lib/pipeline-stage.mjs`, the one place for the
  rules): every open Work row gets one stage (closed and merged rows none). In order: an agent
  run in progress naming it (the newest: implement → Implementing, review → In review, revise
  → Revising, repair → Fixing CI, resolve → Resolving conflicts; the badge links the run and
  says how long it has run); `hold`, `needs-owner` or `agent-stuck` on it or its open PR →
  Waiting on owner (saying which); an open PR (the row, or an issue's linked PR): CI failed →
  Fixing CI, `review-changes` → Revising, `review-ok` with CI passed (or unknown) → Ready to
  merge, else In review; an open issue whose PR merged → Merged; labelled `agent` → Queued;
  else Not started. **A copy in InvokeDB** (#81, `lib/live-copy.mjs`, like the boards' #77):
  the boards' refresh (`refresh_boards`, under the same lock) also reads, per repo on the
  boards, the `in_progress` and `queued` workflow runs, the recent runs (for each PR's newest CI
  run, the project's `ci_workflow` or `ci`) and the open PRs (labels, head branch)
  (`fetch_live`), and writes what changed (`diff_live`) into **`live_pipeline`**: a row per run
  (`run:<repo>:<id>`), open PR (`pr:<repo>:<n>`) and repo GitHub wouldn't read
  (`failed:<repo>`), and a `meta` row with the read's time. Its errors never fail the boards'
  refresh (`live_error` in its answer). Work reads it with the boards (`board_items()` →
  `live`, `live_from_rows`), so a load makes no GitHub call; with no copy, or one older than
  `LIVE_MAX_AGE_MS` (3 min), the stages come from the labels. Durations tick from each run's
  stored `started_at`.
  A run names its PR by its PR list or its head branch, and its issue by a `<issue>-<slug>`
  branch or, for implement (dispatched on `main`), `#N` in its title. The "Running now" strip
  above the table lists every such run (hidden when none). It needs **`GITHUB_READ_TOKEN`**
  (server-only, in Vercel's Production and Preview env vars): a **classic** token with `repo`
  and `read:project` (owner's call: Work's live boards, #52, read the user's Projects with it,
  which a fine-grained token can't), used only to read. Without it Work has no boards (the
  card above); a repo GitHub won't read is named and its stages come from the labels alone.
- **Sign in** (#38, `lib/auth.mjs` pure and tested, `lib/session.ts` `server-only`, routes
  `app/auth/{login,callback,logout}`, the header's `components/account.tsx`: for the owner the
  Agent button, then the login as a menu holding Sign out (Admin, #79, is in the nav since #112), `components/account-menu.tsx`, #71): a hand-written
  GitHub OAuth flow, scope `public_repo`, with a random `state` in a 10-minute httpOnly cookie.
  Only `OWNER_LOGIN` (default `stevehetzl`) gets a session: a cookie with the login and token,
  AES-GCM-sealed (key: SHA-256 of `AUTH_SECRET`) with its expiry inside, httpOnly, Secure,
  SameSite=Lax, 7 days; anyone else goes back to `/work?signin=denied`. `session()` →
  `{ login, token } | null` re-checks the login. Env vars (Vercel, Production only):
  `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `AUTH_SECRET` (32+ characters), `OWNER_LOGIN`;
  without the first three there's no Sign in link and the app is read-only as before. The
  token never reaches a client component or a log. A write must call `session()` itself,
  never trust the header; there are two: the `agent` toggle (#39, above) and Create (below).
- **Create** (#45, `lib/issue-create.mjs` pure and tested, the Server Action
  `lib/issue-actions.ts`, the cards `components/draft-batch.tsx`): each draft card in the Agent
  panel has two buttons, Create and Create and Assign Agent (adds `agent`, #125) and, with
  several drafts, a checkbox to leave it out; below them Create all and Create all and Assign
  Agent file the
  checked ones in the order shown, each in its own repo. The action checks `session()` and
  takes the repo only if a stored `board_items` row has it (`check_draft`), then posts the
  issue with the owner's token, never retried, after looking for an open issue of the same
  title the owner opened that day (returned instead, so a lost answer doesn't file it twice, after adding any asked-for
  label it lacks, `agent` included).
  Results show per card; a failure doesn't stop the rest and a retry skips those created. A
  body's `#draft-N` (the planner prompt asks for it) becomes `owner/name#number` once draft N
  is created; a draft linking to one not created yet waits. A created draft stays shown as
  created in this browser after a reload (#130, `lib/draft-created.mjs`: localStorage
  `agent-created`, keyed by the conversation, the draft's repo and its original title, with the
  filled body, the newest 200); on another device the buttons show again, and Create returns
  "Already filed" for the same day. GitHub's auto-add puts the issue
  on its board. The owner's OAuth App has the callback
  `https://console.stevehetzel.com/auth/callback` (README, "Signing in"), so sign in there;
  from the old `agent-evals-app.vercel.app` host GitHub refuses the `redirect_uri`.
- **Admin** (#79, `app/admin/page.tsx`, its rules `lib/admin-health.mjs`, pure and tested):
  owner only (`session()`; anyone else gets a card), linked from the nav after About
  for the owner only (#112, `components/nav-admin.tsx`; the link only hides it). One row per part, each `ok` / `warn` (Behind) / `down` / unknown when its read failed:
  the **pinger** (`board_sync.pinged_at`, OK within `PINGER_OK_MS`, 2 min), the **boards copy**
  (`fetched_at`: OK within 2 min, Behind to 15, then Down; a stored `error` is Down; its
  `rows`), the **bridge** (`components/bridge-health.tsx` asks `/health` from the browser, as
  the Agent panel does), the **hourly collect** (`collect_runs` in `lib/github-live.ts`: the
  last 10 runs of `collect.yml` in this repo and the steps of the newest finished one, cached a
  minute, with `GITHUB_READ_TOKEN` or unauthenticated since the repo is public; a failed run is
  Down, one whose `Collect` step was skipped (no InvokeDB key) or over 2¼ h old Behind) and the
  **judges** (`judge_costs()`: every project's `eval_results`, only `judged_at` and `cost_usd`;
  the last judgment and this UTC month's spend against `JUDGE_CAP_USD`, Behind from 80%).
  Read-only.
- **The bridge** (#43, `bridge/`, read `bridge/README.md`): a small Node service on the owner's
  Mac mini that runs `claude -p` (the owner's Claude subscription) for the **Agent** panel
  (#44, #63; in the header on every page since #71), reachable only over the owner's Tailscale (`tailscale serve`, port 8443) and
  only for `BRIDGE_OWNER`. Claude gets read-only tools over the bridge's own clones of the
  repos' `main` (#103: `~/.console-bridge/repos`, reset every minute, never `~/dev`; with the
  owner's notes, `stevehetzl/workspace`, read but never drafted into) (no
  writes, no secret files), works out the repo from the request, and returns draft issues
  naming their repo; the console files them (#45). **Conversations** (#80) are kept by the
  bridge, one JSON file each in `~/.console-bridge/conversations` (`BRIDGE_CONVERSATIONS`),
  beside the Claude session they resume (owner's ask: there or InvokeDB; there, since a
  conversation only works where its session is, its text stays on the tailnet, and no write
  key is needed): `GET /conversations`, `GET /conversations/<id>`, and `POST /plan` with a
  `conversation_id` continues one. The panel lists them (Conversations), opens and continues
  any. Which is open lives only in the page (#177): a reload starts the panel closed (only its
  place and size, `agent-panel-box`, are remembered) and its first open on a new conversation;
  moving between pages keeps both. A message sent while Claude works is queued (pending, removable) and goes as the next
  turn, all queued at once (`take_queued`); the box grows from 2 lines to 10
  (`composer_height`); both in `lib/agent-chat.mjs`. The CLI feel (#84), also there: Esc
  stops a turn; ↑ / ↓ in an empty box recall earlier messages (`history_entries`,
  `history_step`: this conversation's, then the ones this browser kept in `agent-history`,
  `remember`); a reply's text and steps keep their streamed order (`parts`, `turn_parts`; a
  stored turn shows its steps, then its text, since the bridge keeps them apart); `/new`,
  `/resume` and `/clear` (`SLASH_COMMANDS`, `slash_menu`, `parse_slash`; `/clear` empties the
  view, the conversation goes on). Replies and the owner's messages (#98; queued ones stay
  plain) are Markdown, GFM pipe tables included (aligned per column, a wide one scrolling
  sideways): `lib/markdown.mjs` reads them into plain data that `components/markdown.tsx`
  renders as React elements, never as HTML, with only http(s) and mailto links. **Screenshots**
  (#99): an image pasted or dropped on the box is attached (thumbnails with ×; `check_images`:
  PNG, JPEG, GIF or WebP, 5 MB each, 4 a message, queued messages' combined by `take_queued`)
  and sent as `images: [{ media_type, data }]` (base64) with the prompt, which may then be
  empty; the bridge checks them again (`plan_images`, a 400; `MAX_BODY` 28 MB), runs a turn
  with images with `--input-format stream-json` (`claude_stdin`) and keeps only their count
  (`images` on the owner's turn), so a reloaded conversation says "N screenshots". It's not part of the Next.js app or Vercel; pm2
  runs it as `console-bridge`. **`bridge/` is a held path**: it decides what runs on the Mac.
  Never loosen its tool lists or checks without the owner.

## Code

- Node 22. `lib/` is plain ESM (`.mjs`, JSDoc), shared by the scripts and the app:
  `parse.mjs`, `signal.mjs`, `stats.mjs`, `time-to-signal.mjs`, `escapes.mjs`, `projects.mjs`
  `durations.mjs`, `judges.mjs`, `eval-stats.mjs`, `evals-nav.mjs`, `pipeline-stage.mjs`,
  `agent-chat.mjs`, `draft-created.mjs`, `work-groups.mjs`, `markdown.mjs`, `admin-health.mjs`, `status.mjs`, `label-toggle.mjs`, `refresh-failure.mjs`,
  `replay.mjs` (#104: the replay suite's cases, their pick and rows, two labels compared; #105: the runner's branch, caller rewrite and issue; #106: the marker read back, a case's checks, totals and outcomes; #107: the comparison page's labels, default pair and links),
  `issue-create.mjs` (but its `file_issue`, given a `fetch`) and `auth.mjs` are pure (as are
  `live-copy.mjs`'s `live_rows`, `live_from_rows` and `diff_live`) (a
  job and its log → `runs`/`spans`; a PR → a `work_items` row; runs → the overview and a
  trace's waterfall; work items → their gaps, median/p90 per day or week, the gap that grew
  and the slowest items; a merged PR and what followed it → its escape, and work items → the
  escape rate; a `projects` row → checked settings; milliseconds → '1 h 5 min' or
  '1.5h', re-exported by `format.ts`; a PR → a judge's prompt, its answer → a score; results
  → the Judges page; a path → the project picker's links, projects → the All
  table's sort; settings and a cookie → the owner's session or none) and have unit tests in
  `test/` (`npm test`, `node:test`); new pure logic gets tests too. `github.mjs`,
  `invokedb.mjs` and `anthropic.mjs` are thin clients, `collect.mjs` and `scripts/judge.mjs`
  the orchestration.
- **The app** is Next.js 16 (App Router, TypeScript) with **Cache Components** on: read
  `node_modules/next/dist/docs/` before changing how pages fetch (the block below). Every page
  reads InvokeDB at request time: an async component inside `<Suspense>` that first awaits
  `connection()`, so `next build` never needs the key (CI builds without it). The reads in
  `lib/data.ts` are `'use cache'` + `cacheLife('minutes')`. `lib/data.ts` imports
  `server-only`: the key must never reach the browser, and nothing named `NEXT_PUBLIC_*` holds
  it. Client components (`'use client'`) get plain data only (no functions as props).
- Routes (#49; nav: Work · Evals · About · Admin for the owner, #112): `/` is Work (#30: every board of the owner,
  read-only, below). For the signed-in owner, an **Agent** button in the header (every page,
  left of the login menu, #71) opens a floating, draggable, resizable chat with Claude on the
  Mac mini, #63 (its title bar shows whether the bridge answers):
  `components/agent-panel.tsx`, its geometry `lib/agent-panel.mjs`, the chat
  `components/agent-chat.tsx` (its rules `lib/agent-chat.mjs`, #80); the browser streams from the bridge at `NEXT_PUBLIC_BRIDGE_URL`,
  never the server; see `bridge/README.md`. `/evals` is Evals' All (every project in one table: runs, cost,
  success, last run over 30 days, sortable by `?sort=&dir=`). **Quiet projects** (#166,
  `activity_window` and `quiet_note` in `lib/stats.mjs`, the one place for the rule): a
  project with no run in the chosen range (All's 30 days, the overview's and time to signal's
  7/30/90) shows that range up to the end of its last run's UTC day instead of now, and says
  so ("No agent runs since Dec 23; showing the 30 days before then."); All marks the row
  quiet; a project with a run in the range, or the range "All" (every run), is unchanged. `/evals/<project>` (overview,
  with the project's description), `/evals/<project>/runs`, `/evals/<project>/runs/<run_id>`,
  `/evals/<project>/signal` (time to signal; CI and the review run
  side by side from the PR's opening, so both are timed from it and the merge from the later;
  below it the escape rate per day or week of the merge, and the escapes with their evidence),
  `/evals/<project>/judges` (#5, the Judges tab since #158, `/evals/<project>/evals` redirecting to it: each judge's pass rate, pass rates by week of the merge, every judgment with its reasoning, filtered by outcome and judge, #168), `/evals/replay`
  (#107, two replay labels compared, above), `/auth/login`,
  `/auth/callback` and `/auth/logout` (#38, sign in, below; the callback returns to `/`;
  `/plan`, the Agent panel's first home, redirects to `/`), `/admin` (#79, owner only, below)
  and `/about`
  (About: the data's source, the glossary, adding a project). Every Evals page opens with
  the Project menu (`components/project-picker.tsx`, from `app/evals/layout.tsx`; its links and
  the All table's sort are `lib/evals-nav.mjs`): a project keeps the current tab, All goes to
  `/evals`. Every read in `lib/data.ts` filters on the project (`board_items()`, every
  board, reads InvokeDB's copy of the boards, not one project's rows), and a run of another project reads as not found. `next.config.ts`
  redirects the old URLs permanently: `/p/<project>/*` → `/evals/<project>/*`, `/work` → `/`,
  and the pre-#11 `/runs` URLs to InvokeDB's.
- Look: colours are tokens in `app/globals.css` (light, and dark from the device or
  `data-theme`), from the dataviz reference palette: each agent has a fixed categorical slot
  (`agent_color` in `lib/format.ts`: InvokeDB's agent names keep theirs everywhere, others take
  one by their place in the project's `agent_workflows`), outcomes use the
  status colours with their word. Charts are hand-drawn SVG (`components/bar-chart.tsx`, hover
  tooltip, a table view), no chart library. Works at phone width.
- **Terms** (#27): `lib/glossary.ts` is the one place the app's terms are defined (a sentence
  or two each; Cost is the API-equivalent price Claude Code reports, not a subscription bill).
  `<Term id>` (`components/term.tsx`) marks a term with a dotted underline and shows its
  definition on hover, focus or tap; use it where a term first appears on a page (tile labels,
  table headers, chart titles), and `/about` renders the whole glossary. A new term shown in
  the app gets an entry there, not an inline explanation. Each project page opens with one
  `page-note` line saying what it answers.
- CI (`.github/workflows/ci.yml`): lint, typecheck (`next typegen && tsc`), tests and build on
  every PR and push to `main`.
- **E2E after each deploy** (#18, `.github/workflows/e2e.yml`, on `deployment_status`, which
  Vercel's GitHub app sets): a successful deploy runs the Playwright test in `e2e/`
  (`npm run e2e`, `playwright.config.ts`; `E2E_BASE_URL`, default production) against
  `https://console.stevehetzel.com` for production and the preview's own URL for a PR, with
  the `x-vercel-protection-bypass` header from the repo secret
  `VERCEL_AUTOMATION_BYPASS_SECRET` (without it previews are skipped). It only opens pages:
  Evals lists `invokedb`; its overview, runs, a run's trace and time to signal show data; no
  console errors from the app's origin. A failed deploy or E2E run reports with the build log
  (`vercel inspect --logs`, secret `VERCEL_TOKEN`): production → one open issue
  "Production deploy or E2E failed" (labelled `bug`, later failures comment on it), a preview
  → a comment on its PR, and a Telegram message (`TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`).
  Each secret is optional; what's missing is skipped with a notice. The E2E test isn't part
  of `npm test` or CI (it needs a deploy). When a page's markup changes, keep `e2e/` in step.
- **Hosting: Vercel**, live at **https://console.stevehetzel.com** (since 2026-11-29: a CNAME
  `console` in the owner's Cloudflare zone `stevehetzel.com`, **DNS only**, not proxied, so
  Vercel can issue its certificate); `https://agent-evals-app.vercel.app` stays attached and
  works too (`agent-evals.vercel.app` is someone else's). Use the new address for anything
  new (links, OAuth callbacks). The project `agent-console` is on the owner's **personal Hobby account**, team
  slug `steve-cfd0` (sign in with **Continue with GitHub**; signing in by email lands on a
  different account, Dirty Devices LLC). Vercel's GitHub integration deploys `main` to
  production and every PR to a preview (its own URL, behind Vercel's login). Env vars in the
  project (Production and Preview): `INVOKEDB_API_KEY`, a **read-only** key for all tables
  (`agent-evals-vercel`; the read-write key stays in `.env.local` for the collector),
  `INVOKEDB_BASE`, `GITHUB_READ_TOKEN` (#50, #52: read-only GitHub for the Work page's
  boards and live stages, never `NEXT_PUBLIC_*`), and for the boards' copy (#77)
  `INVOKEDB_BOARDS_KEY` (read-write on `board_items`, `board_sync` and `live_pipeline` only) and
  `BOARDS_REFRESH_SECRET` (the pinger's; the same value in the Mac mini's `.env.local`). Nothing in the repo configures Vercel; a new env var is added in the
  project's settings, then redeployed.
- **Dates read back from InvokeDB** are ISO 8601 UTC with milliseconds since
  stevehetzl/invoke-db#365 (2026-11-28). Before that they were `YYYY-MM-DD hh:mm:SS A`, UTC, to
  the minute; `parse_db_date` (`lib/dates.mjs`) reads both, so keep using it, and
  `changed_fields` still compares work-item dates to the minute (harmless). Durations are
  their own `duration_ms` columns.
- The collector loops over the active projects and is idempotent per project: a workflow run
  already in that project's `runs` is skipped (after its backfill it only lists runs from 2
  days before its newest one), spans are written before their run, and a work item (keyed by
  project and PR) is only updated when a field changed; closed ones, and merged ones with E2E
  whose escape is decided, aren't looked at again. A merged PR's changed files (and those of
  its candidate fixes) are read only once its 7 days have passed and while its `escaped` is
  still null; rows from before #15 have none, so the next collect backfills them. A project
  that fails (#147: GitHub won't read its repo, say) is skipped with a `::warning::` (saying
  plainly when the token can't read the repo: set `COLLECT_GITHUB_TOKEN`) and the others, and
  judging, still run; `npm run collect` exits non-zero only when every project failed. `scripts/migrations/` holds one-off data changes (the 2026-11-28 one put the
  pre-#11 rows under `invokedb`; the 2026-11-29 one moved `agent-evals` rows, and the slug in
  `eval_results.result_id`, to `agent-console`).
- The agent runs: one per job whose `claude-code-action` step ran. A job's log names its PR,
  issue or branch in `PR:`/`ISSUE:`/`BRANCH:` env lines; the rest comes from the PRs' links.

## Schema

`lib/schema.mjs` is the one definition of the InvokeDB tables (string, number and date columns;
booleans as 1/0 numbers). To change it, edit that file and run `node scripts/setup-tables.mjs`,
which only adds tables and columns. Renames, type changes and drops are done by hand in the app.
The account is marked internal in InvokeDB (no counted caps; done 2026-11-28 with a direct SQL
update, since the admin area refuses an admin's own account).

## How work is tracked

- **A CLI session starts with `npm run status`** (#83, `scripts/status.mjs`, its formatting
  `lib/status.mjs`, pure and tested): Work's view from InvokeDB's copy of the boards (Needs
  you, In Progress, each board's next Todo, `(queued)` when labelled `agent`, and its Backlog
  count; `--board <n>`,
  `--all`, `--json`), grouped by `lib/boards.mjs`'s own rules, no GitHub calls; it warns when
  the copy is over 10 min old (the pinger may be down). The boards and Work are the live
  status; the workspace handoffs (`HANDOFF.md` across projects, and each project's
  `projects/<project>/<NAME>_HANDOFF.md`) hold decisions and what waits on the owner, not issues.
- Issues in this repo, in priority order on the project board **agent-console**
  (https://github.com/users/stevehetzl/projects/2). "What's next" is the top `Todo` item. The
  board adds new open issues by itself (filter `is:issue is:open`).
- Every change has an issue; branch `<issue>-<slug>`, open a PR with `Closes #N`. Merge only when
  the owner says so. Commit or push only when asked or when working an issue.
- **No `Co-Authored-By` or other Claude attribution** in commits or PRs.
- Gaps found in InvokeDB (missing API or MCP features) become issues in `stevehetzl/invoke-db`,
  not workarounds here when they're small to fix there.

### The cloud agent (stevehetzl/agent-pipeline)

The workflows in `.github/workflows/` other than `ci.yml` and `collect.yml` are thin callers of
[agent-pipeline](https://github.com/stevehetzl/agent-pipeline)'s reusable workflows (adopted
2026-11-28, agent-pipeline#3), the same pipeline InvokeDB runs:

- The owner labels an issue `agent`; the **queue** starts **implement** on it, one at a time, in
  board order. The agent branches, makes the change, runs lint, typecheck, tests and build, and
  opens a PR labelled `agent-pr`.
- **Review** (Claude) labels each PR `review-ok` or `review-changes`; **revise** answers or fixes
  the findings (2 rounds at most); **repair** fixes failed CI; **resolve** merges `main` into
  conflicting PRs; **automerge** merges once CI passed and the review said `review-ok`. A PR
  touching `.github/` gets `needs-owner` instead. `hold` keeps any PR for the owner.
- `agent-stuck` means it needs the owner; `agent-found` issues are follow-ups an agent filed
  (bugs are queued by themselves, the rest wait for the owner's `agent`).
- **security-fix** (CodeQL, every 3 hours) and **deps-update** (monthly) open their own PRs.
- The agents have no InvokeDB key and must never write to it (their callers say so). Settings
  for the agents (check commands, the review's focus) are the callers' `with:` inputs.
- Secrets: `CLAUDE_CODE_OAUTH_TOKEN` (set), `PROJECTS_TOKEN` (optional, for board order; without
  it the queue takes issues by number and follow-ups aren't added to the board).
- The callers pin `@v1`; a fix in agent-pipeline reaches this repo when the tag moves.

## InvokeDB access

- `.env.local` (gitignored, never commit it or print it): `INVOKEDB_BASE`
  (`https://api.invokedb.com`) and `INVOKEDB_API_KEY` (read-write, all tables). Only server-side
  code and scripts use the key; it must never reach the browser.
- **The hourly collector** (`.github/workflows/collect.yml`, #6) runs `npm run collect` in
  Actions with the repo secrets `INVOKEDB_API_KEY` (the read-write key) and `INVOKEDB_BASE`, and
  reads GitHub with the workflow token or `COLLECT_GITHUB_TOKEN` (optional, for another repo's
  job logs if the workflow token can't read them). It's the only workflow with an InvokeDB key;
  the agent workflows have none. Without the secrets it leaves a notice and stops.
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
- `ANTHROPIC_API_KEY` (the judges, #5) is in `.env.local` and the repo secrets: a key of the
  Anthropic Console workspace `agent-evals`, capped at $5 a month. Server-side and scripts only.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
