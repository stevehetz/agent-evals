# The bridge (the Agent panel)

The console's **Agent** panel on Work (#44, #63) talks to Claude Code on the owner's Mac mini,
through this small service, so planning runs on the owner's Claude subscription. A hosted app
can't sign in with a claude.ai account; Claude Code on the owner's own machine can.

```
browser (on the tailnet) ──HTTPS──▶ tailscale serve :8443 ──▶ 127.0.0.1:8787 bridge ──▶ claude -p
```

- **Reachable only from the owner's tailnet.** The bridge listens on `127.0.0.1`; `tailscale
  serve` (tailnet only, not Funnel) gives it an HTTPS address and adds the
  `Tailscale-User-Login` header, which must equal `BRIDGE_OWNER`. Browser requests must also
  come from an allowed origin (`https://console.stevehetzel.com`, `http://localhost:3000`).
- **No repo to pick (#63).** The owner says what they want; Claude works out which of the
  bridge's repos (`BRIDGE_REPOS`, listed in its prompt with their checkouts) it's about, and
  each draft names its repo (one outside the list comes back as null).
- **It reads its own copies of `main` (#103), never the owner's working checkouts.** The
  default repos (invoke-db, agent-console, agent-pipeline, dash and the owner's notes,
  `workspace`) are clones in `BRIDGE_MIRRORS` (default `~/.console-bridge/repos`): cloned
  (shallow) when missing, and every `BRIDGE_SYNC_SECONDS` (default 60) fetched, reset hard to
  `origin/HEAD` and cleaned, skipped while a turn runs. So Claude sees what's merged on GitHub,
  at most about a minute old, whatever branch `~/dev` is on. Nobody works in these folders, so
  the reset loses nothing; a `BRIDGE_REPOS` path outside that folder is never synced.
  `stevehetzl/workspace` (`AGENTS.md`, `HANDOFF.md`) is read at the start of a conversation,
  and its `projects/<project>/` (that project's `<NAME>_HANDOFF.md` and planning docs) once
  Claude knows which repo it's about; it's never drafted into (`NOTES_REPOS`). `/health` gives each copy's `synced_at` and `error`.
- **Claude can only read.** Each turn runs `claude -p` in an empty folder (`BRIDGE_WORKDIR`,
  default `~/.console-bridge/workspace`, the same every turn so `--resume` finds the session)
  with the tools Read, Grep, Glob and Bash, `--permission-mode dontAsk` (anything not allowed
  is denied, never asked), no user/project settings and no MCP servers. Read, Grep and Glob are
  allowed only under the repos' checkouts, by absolute path (`Read(//Users/…/invoke-db/**)`):
  files elsewhere on the Mac mini (`~/.ssh`, `~/.claude.json`, other projects) are denied to the
  file tools and to shell reads. Bash runs only `gh issue list/view`, each on its own (`cd …
  &&` chains are refused); writes (`touch`, redirects) are denied. Files that may hold secrets
  (`.env*`, `*.pem`, `*.key`, `config/`, `secrets/`, `.git/`) are denied by **absolute** rules
  (`Read(//**/.env*)`): relative `**/.env*` rules only match under the working folder, and with
  them a turn from the work folder could read a repo's `.env.local`. Checked by hand with real
  `claude -p` on 2026-11-29.
- **It drafts; the owner files.** Claude ends a reply with an `issue-drafts` block (see
  `planner-prompt.md`); the console shows the drafts and files them with the owner's GitHub
  sign-in (#45). Claude never writes to GitHub.
- One plan at a time (a second gets 429), 5 minutes at most per turn, prompts up to 8,000
  characters. Closing the browser stops the run.
- **Screenshots (#99):** a message may carry up to 4 images (PNG, JPEG, GIF or WebP, 5 MB
  each decoded, Claude's per-image limit), so a request body may be up to 28 MB
  (`MAX_BODY`: 4 × 5 MB as base64 plus the prompt). A turn with images runs `claude` with
  `--input-format stream-json` and writes one user message on stdin (the images, then the
  prompt as text); a text-only turn writes the prompt as plain text, as before. Only how many
  images a message had is kept in its conversation, never the images.
- **It keeps the conversations (#80)**, one JSON file each (`<id>.json`, mode 600) in
  `BRIDGE_CONVERSATIONS` (default `~/.console-bridge/conversations`, beside the empty work
  folder, never in it, and outside every repo, so Claude can't read them): the owner's
  messages and Claude's replies with their steps, drafts and errors, the title (the first
  line of the first message) and the Claude session to resume. Here rather than in InvokeDB
  because a conversation is only useful where its Claude session is (`--resume` needs this
  Mac), its text is what Claude read in private repos and stays on the tailnet, the console
  needs no InvokeDB key that writes, and it works from any of the owner's devices (the
  browser only remembers which one is open). A turn is saved as it goes; one that ended
  without Claude's result (Stop, a closed tab) says `Stopped.`. Nothing deletes them: remove
  a file by hand to forget one.

## API

- `GET /health` → `{ ok, busy, repos }`
- `GET /conversations` → `{ conversations: [{ id, title, created_at, updated_at, messages }] }`,
  the newest activity first (200 at most).
- `GET /conversations/<id>` → the whole conversation: `{ id, title, created_at, updated_at,
  session_id, turns: [{ role: 'you', text, images?, at } | { role: 'claude', text, tools, drafts,
  error, cost_usd, at }] }` (`images`: how many screenshots the message had); 404 when there's
  none.
- `POST /plan` with `{ "prompt": "...", "images"?: [{ "media_type": "image/png", "data":
  "<base64, no data: prefix>" }], "conversation_id"?: "<uuid>", "session_id"?: "<uuid>" }`
  (a `repo` is ignored; `prompt` may be empty when there are images; a bad image, more than 4,
  or one over 5 MB is a 400): a `conversation_id` continues that conversation, resuming its session
  (404 when there's none); without one a new conversation starts (resuming `session_id` when
  given) → server-sent events: `conversation` (`id`, `title`: first, the conversation to send
  next turn), `session` (Claude's session id), `text` (`delta`), `tool` (`name`,
  `detail`), `denied`, `drafts` (`drafts: [{ repo, title, labels, body }]`), `result`
  (`session_id`, `text`, `is_error`, `cost_usd`: what the same tokens would cost on the API;
  on the subscription it's covered by its limits), `error`.

## Setup on the Mac mini (once)

1. `bridge/.env` (gitignored), with your Tailscale login:

   ```sh
   BRIDGE_OWNER=you@example.com
   # optional: BRIDGE_PORT=8787  BRIDGE_MODEL=...  BRIDGE_TIMEOUT_S=300
   # BRIDGE_CONVERSATIONS=/Users/you/.console-bridge/conversations   (where conversations are kept)
   # BRIDGE_REPOS=stevehetzl/invoke-db=/Users/you/.console-bridge/repos/invoke-db,...
   #   (default: the five repos, as the bridge's own clones in BRIDGE_MIRRORS)
   # BRIDGE_MIRRORS=/Users/you/.console-bridge/repos   BRIDGE_SYNC_SECONDS=60
   ```

2. Start it under pm2, from the repo root: `pm2 start bridge/ecosystem.config.cjs && pm2 save`.
3. Give it a tailnet address: `tailscale serve --bg --https=8443 http://127.0.0.1:8787`
   (port 8443 because `/` on 443 already serves dash). Check with `tailscale serve status`.
4. From a device on the tailnet: `curl https://<mac-mini>.<tailnet>.ts.net:8443/health`.
5. In Vercel, `NEXT_PUBLIC_BRIDGE_URL=https://<mac-mini>.<tailnet>.ts.net:8443` (#44; not a
   secret: only tailnet devices can reach it).
6. The first time the console calls the bridge, the browser may ask whether
   console.stevehetzel.com may reach devices on your local network: allow it (a public page
   calling a tailnet address). The bridge answers Chrome's private-network preflight.

`claude` must be signed in on the Mac (it is when Claude Code works in a terminal there).
Logs: `pm2 logs console-bridge`. Updating: `git pull`, then `pm2 restart console-bridge`.

## Changing it

`bridge/` is a held path: an agent PR touching it waits for the owner, since it decides what
runs on the Mac. Tests: `test/bridge.test.mjs` (`npm test`).
