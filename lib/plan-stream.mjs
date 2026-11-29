// Pure helpers for the Plan with Claude panel (#44): reading the bridge's server-sent events
// (bridge/README.md) as they arrive, and the repos the panel offers. Tested in
// test/plan-stream.test.mjs.

/**
 * A parser for a text/event-stream body that arrives in chunks: feed(chunk) returns the
 * complete events so far, as the JSON objects in their `data:` lines (each carries its own
 * `type`); a partial event waits for the next chunk. Lines that aren't JSON are skipped.
 */
export function sse_parser() {
    let buffer = '';
    return {
        feed(chunk) {
            buffer += chunk.replace(/\r\n/g, '\n');
            const out = [];
            let end;
            while ((end = buffer.indexOf('\n\n')) >= 0) {
                const block = buffer.slice(0, end);
                buffer = buffer.slice(end + 2);
                const data = block
                    .split('\n')
                    .filter(l => l.startsWith('data:'))
                    .map(l => l.slice(5).replace(/^ /, ''))
                    .join('\n');
                if (!data) continue;
                try {
                    const event = JSON.parse(data);
                    if (event && typeof event.type === 'string') out.push(event);
                } catch {
                    // not an event we know
                }
            }
            return out;
        }
    };
}

/** The repos to plan in: the bridge's checkouts (its /health `repos`, as rows), distinct, the console's own first. */
export function plan_repos(rows, first = 'stevehetzl/agent-console') {
    const repos = [...new Set(rows.map(r => r.repo).filter(r => typeof r === 'string' && r.includes('/')))];
    return repos.sort((a, b) => (a === first ? -1 : b === first ? 1 : a.localeCompare(b)));
}

/** The reply text shown in the chat: the draft block is shown as cards, not as raw JSON. */
export function visible_text(text) {
    return String(text || '')
        .replace(/```issue-drafts\s*\n[\s\S]*?(```|$)/g, '')
        .trimEnd();
}

/** The bridge's base URL from NEXT_PUBLIC_BRIDGE_URL, without a trailing slash; null if unset. */
export function bridge_url(value) {
    const v = String(value || '').trim().replace(/\/+$/, '');
    return /^https?:\/\/[^\s/]+$/.test(v) ? v : null;
}
