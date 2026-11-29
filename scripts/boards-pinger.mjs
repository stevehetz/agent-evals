#!/usr/bin/env node
// The Mac mini's pinger (#77): calls the console's /api/boards/refresh every minute, so Work's
// copy of the boards in InvokeDB stays current when nobody is looking. All the work happens on
// Vercel; this only knocks. If it stops (the Mac mini asleep), Work still works: a visit after a
// gap refreshes first.
//
//   pm2 start scripts/boards-pinger.mjs --name console-pinger && pm2 save
//
// Reads BOARDS_REFRESH_SECRET (the same value as in Vercel) and, optionally,
// BOARDS_REFRESH_URL (default https://console.stevehetzel.com/api/boards/refresh) and
// BOARDS_PING_SECONDS (default 60) from .env.local. Logs one line per call.

import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const env_file = fileURLToPath(new URL('../.env.local', import.meta.url));
if (existsSync(env_file)) process.loadEnvFile(env_file);

const url = process.env.BOARDS_REFRESH_URL || 'https://console.stevehetzel.com/api/boards/refresh';
const secret = process.env.BOARDS_REFRESH_SECRET;
const every = Math.max(15, Number(process.env.BOARDS_PING_SECONDS) || 60) * 1000;

if (!secret) {
    console.error('BOARDS_REFRESH_SECRET is not set (put it in .env.local)');
    process.exit(1);
}

async function ping() {
    const started = Date.now();
    try {
        const res = await fetch(url, {
            method: 'POST',
            headers: { authorization: `Bearer ${secret}` },
            signal: AbortSignal.timeout(55_000)
        });
        const body = await res.text();
        console.log(`${new Date().toISOString()} ${res.status} ${Date.now() - started} ms ${body.slice(0, 200)}`);
    } catch (e) {
        console.log(`${new Date().toISOString()} failed after ${Date.now() - started} ms: ${e instanceof Error ? e.message : e}`);
    }
}

await ping();
setInterval(ping, every);
