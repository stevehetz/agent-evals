# The bridge (Plan with Claude)

The console's **Plan with Claude** panel (#44) talks to Claude Code on the owner's Mac mini,
through this small service, so planning runs on the owner's Claude subscription. A hosted app
can't sign in with a claude.ai account; Claude Code on the owner's own machine can.

```
browser (on the tailnet) ──HTTPS──▶ tailscale serve :8443 ──▶ 127.0.0.1:8787 bridge ──▶ claude -p
```

- **Reachable only from the owner's tailnet.** The bridge listens on `127.0.0.1`; `tailscale
  serve` (tailnet only, not Funnel) gives it an HTTPS address and adds the
  `Tailscale-User-Login` header, which must equal `BRIDGE_OWNER`. Browser requests must also
  come from an allowed origin (`https://console.stevehetzel.com`, `http://localhost:3000`).
- **Claude can only read.** Each turn runs `claude -p` in the repo's checkout with the tools
  Read, Grep, Glob and Bash, `--permission-mode dontAsk` (anything not allowed is denied, never
  asked), no user/project settings and no MCP servers. Read, Grep and Glob are allowed only in
  that checkout (`./**`): files elsewhere on the Mac mini (`~/.ssh`, other projects) are denied
  to the file tools and to shell reads. Bash runs only `gh issue list/view` and
  the read-only commands Claude Code allows by itself; writes (`touch`, redirects to files) are
  denied. Files that may hold secrets (`.env*`, `*.pem`, `*.key`, `config/`, `secrets/`,
  `.git/`) are denied to Read and to shell reads alike. Checked by hand on 2026-11-29.
- **It drafts; the owner files.** Claude ends a reply with an `issue-drafts` block (see
  `planner-prompt.md`); the console shows the drafts and files them with the owner's GitHub
  sign-in (#45). Claude never writes to GitHub.
- One plan at a time (a second gets 429), 5 minutes at most per turn, prompts up to 8,000
  characters. Closing the browser stops the run.

## API

- `GET /health` → `{ ok, busy, repos }`
- `POST /plan` with `{ "repo": "owner/name", "prompt": "...", "session_id"?: "<uuid>" }` →
  server-sent events: `session` (the id to send next turn), `text` (`delta`), `tool` (`name`,
  `detail`), `denied`, `drafts` (`drafts: [{ repo, title, labels, body }]`), `result`
  (`session_id`, `text`, `is_error`, `cost_usd`: what the same tokens would cost on the API;
  on the subscription it's covered by its limits), `error`.

## Setup on the Mac mini (once)

1. `bridge/.env` (gitignored), with your Tailscale login:

   ```sh
   BRIDGE_OWNER=you@example.com
   # optional: BRIDGE_PORT=8787  BRIDGE_MODEL=...  BRIDGE_TIMEOUT_S=300
   # BRIDGE_REPOS=stevehetzl/invokedb=/Users/you/dev/invokedb,...   (default: the four repos in ~/dev)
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
