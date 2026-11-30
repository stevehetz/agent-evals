#!/usr/bin/env node
// The bridge (#43): lets the console's "Plan with Claude" panel use Claude Code on this Mac
// (the owner's subscription). Listens on 127.0.0.1 only; `tailscale serve` makes it reachable
// from the owner's tailnet over HTTPS and adds the Tailscale-User-Login header it checks.
// Claude gets read-only tools; it drafts issues, it never writes. See bridge/README.md.
//
//   BRIDGE_OWNER=<tailscale login> node bridge/server.mjs

import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    MAX_BODY,
    begin_turn,
    claude_args,
    claude_stdin,
    conversation_list,
    cors_headers,
    draft_repos,
    extract_drafts,
    is_conversation_id,
    new_conversation,
    parse_conversation,
    plan_request,
    record_event,
    refuse,
    settings,
    sse,
    stream_events,
    sync_commands
} from './lib.mjs';

// bridge/.env (gitignored) holds BRIDGE_OWNER and any other BRIDGE_* settings for this Mac
const env_file = fileURLToPath(new URL('./.env', import.meta.url));
if (existsSync(env_file)) process.loadEnvFile(env_file);

const s = settings();
if (!s.owner) {
    console.error('Set BRIDGE_OWNER to your Tailscale login (e.g. you@example.com)');
    process.exit(1);
}
const SYSTEM_PROMPT = readFileSync(fileURLToPath(new URL('./planner-prompt.md', import.meta.url)), 'utf8');
const CLAUDE = process.env.BRIDGE_CLAUDE || 'claude';
// Every turn runs in this empty folder (#63): the same one each time, so --resume finds the
// session, and nothing in it to read; the repos are reached by absolute path
mkdirSync(s.workdir, { recursive: true });
// Conversations (#80), one JSON file each, beside the work folder (never in it)
mkdirSync(s.conversations, { recursive: true, mode: 0o700 });

// The bridge's own clones of the repos (#103), reset to GitHub's default branch every
// s.sync_ms, never while a turn is reading them
mkdirSync(s.mirrors, { recursive: true, mode: 0o700 });
/** Each repo's last sync: { synced_at, error }. */
const mirrors = {};
/** The sync in progress, if any: a turn waits for it, so it never reads a folder mid-reset. */
let syncing = null;

const git = args =>
    new Promise((resolve, reject) =>
        execFile('git', args, { timeout: 120_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (e, _o, err) =>
            e ? reject(new Error(String(err || e.message).trim().slice(0, 300))) : resolve()
        )
    );

function sync_mirrors() {
    if (syncing || busy) return;
    syncing = sync_all().finally(() => (syncing = null));
}

async function sync_all() {
    for (const [repo, dir] of s.repos) {
        // A turn that started meanwhile is waiting: stop between repos, the rest sync next time
        if (busy) return;
        const commands = sync_commands(repo, dir, s, existsSync(path.join(dir, '.git')));
        if (!commands.length) continue;
        try {
            for (const args of commands) await git(args);
            mirrors[repo] = { synced_at: new Date().toISOString(), error: null };
        } catch (e) {
            mirrors[repo] = { synced_at: mirrors[repo]?.synced_at ?? null, error: e.message };
            console.error(`${new Date().toISOString()} sync ${repo}: ${e.message}`);
        }
    }
}

const conversation_file = id => path.join(s.conversations, `${id}.json`);

/** A stored conversation, or null when there's none (or its file can't be read). */
function load_conversation(id) {
    if (!is_conversation_id(id)) return null;
    try {
        const c = parse_conversation(readFileSync(conversation_file(id), 'utf8'));
        return c?.id === id ? c : null;
    } catch {
        return null;
    }
}

/** Writes a conversation whole: a temporary file renamed over it, so a crash never leaves half. */
function save_conversation(c) {
    const file = conversation_file(c.id);
    try {
        writeFileSync(`${file}.tmp`, JSON.stringify(c), { mode: 0o600 });
        renameSync(`${file}.tmp`, file);
    } catch (e) {
        console.error(`couldn't save conversation ${c.id}: ${e.message}`);
    }
}

function all_conversations() {
    let names = [];
    try {
        names = readdirSync(s.conversations).filter(n => n.endsWith('.json'));
    } catch {}
    return names.map(n => load_conversation(n.slice(0, -'.json'.length)));
}

let busy = false;

function send_json(res, status, body, extra = {}) {
    res.writeHead(status, { 'content-type': 'application/json', ...extra });
    res.end(JSON.stringify(body));
}

function read_body(req) {
    return new Promise((resolve, reject) => {
        let size = 0;
        const chunks = [];
        req.on('data', c => {
            size += c.length;
            if (size > MAX_BODY) {
                reject(new Error('body too large'));
                req.destroy();
            } else chunks.push(c);
        });
        req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        req.on('error', reject);
    });
}

const server = http.createServer(async (req, res) => {
    const cors = cors_headers(req.headers.origin, s);
    const url = new URL(req.url, 'http://bridge');

    if (req.method === 'OPTIONS') {
        res.writeHead(Object.keys(cors).length ? 204 : 403, cors);
        return res.end();
    }
    const why = refuse(req.headers, s);
    if (why) return send_json(res, 403, { error: why }, cors);

    if (req.method === 'GET' && url.pathname === '/health') {
        return send_json(res, 200, { ok: true, busy, repos: [...s.repos.keys()], mirrors }, cors);
    }
    if (req.method === 'GET' && url.pathname === '/conversations') {
        return send_json(res, 200, { conversations: conversation_list(all_conversations()) }, cors);
    }
    const one = url.pathname.match(/^\/conversations\/([^/]+)$/);
    if (req.method === 'GET' && one) {
        const c = load_conversation(one[1]);
        return c ? send_json(res, 200, c, cors) : send_json(res, 404, { error: 'no such conversation' }, cors);
    }
    if (req.method !== 'POST' || url.pathname !== '/plan') {
        return send_json(res, 404, { error: 'not found' }, cors);
    }

    let plan;
    try {
        plan = plan_request(JSON.parse(await read_body(req)));
    } catch (e) {
        return send_json(res, 400, { error: e.message }, cors);
    }
    if (busy) return send_json(res, 429, { error: 'busy with another plan; try again shortly' }, cors);
    // Continue a stored conversation (resuming its own session), or start one
    let conv;
    if (plan.conversation_id) {
        conv = load_conversation(plan.conversation_id);
        if (!conv) return send_json(res, 404, { error: 'no such conversation' }, cors);
        plan = { ...plan, session_id: conv.session_id || plan.session_id };
    } else {
        conv = { ...new_conversation(randomUUID(), Date.now()), session_id: plan.session_id };
    }
    conv = begin_turn(conv, plan.prompt, Date.now(), plan.images.length);
    save_conversation(conv);
    busy = true;
    // Never read the copies while they're being reset: wait out a sync in progress (it stops
    // after the repo it's on, since busy is set)
    if (syncing) await syncing;
    if (res.destroyed) {
        busy = false;
        return;
    }

    res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
        ...cors
    });
    const started = Date.now();
    const child = spawn(CLAUDE, claude_args(plan, s, SYSTEM_PROMPT), {
        cwd: s.workdir,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env, CLAUDE_CODE_ENTRYPOINT: 'bridge' }
    });
    // The prompt (and any images, #99) goes on stdin, never as an argument (claude_args says why)
    child.stdin.on('error', () => {});
    child.stdin.end(claude_stdin(plan));

    // The response ends once (finish); the bridge is free again only when claude has exited.
    // Every event the console gets is recorded in the conversation too, and saved (text only
    // with the other events and at the end, not on every delta)
    let finished = false;
    let got_result = false;
    let kill_timer = null;
    const write = event => {
        if (finished) return;
        conv = record_event(conv, event);
        if (event.type === 'result') got_result = true;
        if (event.type !== 'text') save_conversation(conv);
        if (!res.writableEnded) res.write(sse(event));
    };
    // First, which conversation this turn is in (the console keeps it for the next turn)
    write({ type: 'conversation', id: conv.id, title: conv.title });
    const finish = () => {
        if (finished) return;
        // A turn that ended without Claude's result (stopped, the browser went away) says so
        if (!got_result && !conv.turns.at(-1)?.error) conv = record_event(conv, { type: 'error', message: 'Stopped.' });
        save_conversation(conv);
        finished = true;
        clearTimeout(timer);
        if (child.exitCode === null && child.signalCode === null) {
            child.kill('SIGTERM');
            // A claude that doesn't stop within 5 s is killed
            kill_timer = setTimeout(() => child.kill('SIGKILL'), 5000);
        }
        if (!res.writableEnded) res.end();
    };
    const timer = setTimeout(() => {
        write({ type: 'error', message: `stopped after ${s.timeout_ms / 1000} s` });
        finish();
    }, s.timeout_ms);
    // A write to a response the browser has dropped must not crash the bridge
    res.on('error', () => {});
    // The browser went away (closed the tab, "stop"): stop Claude too
    res.on('close', finish);

    let buffer = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
        buffer += chunk;
        let nl;
        while ((nl = buffer.indexOf('\n')) >= 0) {
            const line = buffer.slice(0, nl);
            buffer = buffer.slice(nl + 1);
            for (const event of stream_events(line)) {
                if (event.type === 'result') {
                    write({ type: 'drafts', drafts: extract_drafts(event.text, draft_repos(s)) });
                }
                write(event);
            }
        }
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', c => (stderr = (stderr + c).slice(-2000)));
    child.on('error', e => {
        // claude couldn't start, so there's no close to wait for
        write({ type: 'error', message: `couldn't start claude: ${e.message}` });
        finish();
        busy = false;
    });
    child.on('close', (code, signal) => {
        if (code !== 0) {
            write({ type: 'error', message: `claude exited with ${code ?? signal}`, detail: stderr });
        }
        console.log(
            `${new Date().toISOString()} plan ${conv.id} ${plan.session_id ? 'resume' : 'new'}: exit ${code ?? signal} in ${Math.round((Date.now() - started) / 1000)} s`
        );
        clearTimeout(kill_timer);
        finish();
        busy = false;
    });
});

server.listen(s.port, '127.0.0.1', () => {
    console.log(`bridge on http://127.0.0.1:${s.port} for ${s.owner} in ${s.workdir}; repos: ${[...s.repos.keys()].join(', ')}`);
});
sync_mirrors();
setInterval(sync_mirrors, s.sync_ms);
