#!/usr/bin/env node
// The bridge (#43): lets the console's "Plan with Claude" panel use Claude Code on this Mac
// (the owner's subscription). Listens on 127.0.0.1 only; `tailscale serve` makes it reachable
// from the owner's tailnet over HTTPS and adds the Tailscale-User-Login header it checks.
// Claude gets read-only tools; it drafts issues, it never writes. See bridge/README.md.
//
//   BRIDGE_OWNER=<tailscale login> node bridge/server.mjs

import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import {
    MAX_BODY,
    claude_args,
    cors_headers,
    extract_drafts,
    plan_request,
    refuse,
    settings,
    sse,
    stream_events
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
        return send_json(res, 200, { ok: true, busy, repos: [...s.repos.keys()] }, cors);
    }
    if (req.method !== 'POST' || url.pathname !== '/plan') {
        return send_json(res, 404, { error: 'not found' }, cors);
    }

    let plan;
    try {
        plan = plan_request(JSON.parse(await read_body(req)), s);
    } catch (e) {
        return send_json(res, 400, { error: e.message }, cors);
    }
    if (!existsSync(plan.cwd)) {
        return send_json(res, 400, { error: `no checkout of ${plan.repo} on this Mac` }, cors);
    }
    if (busy) return send_json(res, 429, { error: 'busy with another plan; try again shortly' }, cors);
    busy = true;

    res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
        ...cors
    });
    const started = Date.now();
    const child = spawn(CLAUDE, claude_args(plan, s, SYSTEM_PROMPT), {
        cwd: plan.cwd,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, CLAUDE_CODE_ENTRYPOINT: 'bridge' }
    });
    let finished = false;
    const finish = () => {
        if (finished) return;
        finished = true;
        busy = false;
        clearTimeout(timer);
        if (!child.killed && child.exitCode === null) child.kill('SIGTERM');
        res.end();
    };
    const timer = setTimeout(() => {
        res.write(sse({ type: 'error', message: `stopped after ${s.timeout_ms / 1000} s` }));
        finish();
    }, s.timeout_ms);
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
                    res.write(sse({ type: 'drafts', drafts: extract_drafts(event.text) }));
                }
                res.write(sse(event));
            }
        }
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', c => (stderr = (stderr + c).slice(-2000)));
    child.on('error', e => {
        res.write(sse({ type: 'error', message: `couldn't start claude: ${e.message}` }));
        finish();
    });
    child.on('close', code => {
        if (code !== 0 && !finished) {
            res.write(sse({ type: 'error', message: `claude exited with ${code}`, detail: stderr }));
        }
        console.log(
            `${new Date().toISOString()} plan ${plan.repo} ${plan.session_id ? 'resume' : 'new'}: exit ${code} in ${Math.round((Date.now() - started) / 1000)} s`
        );
        finish();
    });
});

server.listen(s.port, '127.0.0.1', () => {
    console.log(`bridge on http://127.0.0.1:${s.port} for ${s.owner}; repos: ${[...s.repos.keys()].join(', ')}`);
});
