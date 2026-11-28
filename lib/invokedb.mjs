// A small InvokeDB /api/v1 client for server-side code (the key never reaches a browser).

const PAGE = 100; // rows per query page and per write (the plans' rows_per_write)

export class InvokeDB {
    constructor({
        base = process.env.INVOKEDB_BASE || 'https://api.invokedb.com',
        key = process.env.INVOKEDB_API_KEY
    } = {}) {
        if (!key) throw new Error('INVOKEDB_API_KEY is not set (put it in .env.local)');
        this.base = base.replace(/\/+$/, '');
        this.key = key;
        this.calls = 0;
    }

    async call(method, action, table, body) {
        for (let attempt = 1; ; attempt++) {
            this.calls++;
            const res = await fetch(
                `${this.base}/api/v1/${action}?table=${encodeURIComponent(table)}`,
                {
                    method,
                    headers: {
                        authorization: `Bearer ${this.key}`,
                        'content-type': 'application/json'
                    },
                    body: JSON.stringify(body)
                }
            );
            if ((res.status === 429 || res.status >= 500) && attempt < 4) {
                const wait = Number(res.headers.get('retry-after')) || attempt;
                await new Promise(r => setTimeout(r, wait * 1000));
                continue;
            }
            const text = await res.text();
            if (!res.ok) throw new Error(`${action} ${table}: HTTP ${res.status} ${text}`);
            return text ? JSON.parse(text) : null;
        }
    }

    /** Every row matching `filters`, all pages. */
    async query_all(table, { filters, fields, sort } = {}) {
        const rows = [];
        let cursor = null;
        do {
            const page = await this.call('POST', 'query', table, {
                filters,
                fields,
                sort,
                limit: PAGE,
                cursor
            });
            rows.push(...page.data);
            cursor = page.next_cursor;
        } while (cursor);
        return rows;
    }

    async insert(table, rows) {
        for (let i = 0; i < rows.length; i += PAGE) {
            await this.call('POST', 'create', table, rows.slice(i, i + PAGE).map(drop_nulls));
        }
    }

    /** Rows with their `_id` and the fields to change. */
    async update(table, rows) {
        for (let i = 0; i < rows.length; i += PAGE) {
            await this.call('PUT', 'update', table, rows.slice(i, i + PAGE));
        }
    }

    async delete(table, ids) {
        for (let i = 0; i < ids.length; i += PAGE) {
            await this.call('POST', 'delete', table, ids.slice(i, i + PAGE));
        }
    }
}

function drop_nulls(row) {
    return Object.fromEntries(Object.entries(row).filter(([, v]) => v !== null && v !== undefined));
}
