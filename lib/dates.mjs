// InvokeDB's /api/v1 answers date cells as 'YYYY-MM-DD hh:mm:SS A' in UTC, where SS is
// hundredths of a second (an old format of the API), so the seconds are lost on the way out.
// It stores the full time; it only reads back to the minute.

const DB_DATE = /^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d) (AM|PM)$/;
const MINUTE = 60_000;

/** Milliseconds since the epoch from an InvokeDB date cell or an ISO string; NaN if neither. */
export function parse_db_date(value) {
    if (value instanceof Date) return value.getTime();
    if (typeof value !== 'string') return NaN;
    const m = DB_DATE.exec(value.trim());
    if (!m) return Date.parse(value);
    const [, y, mo, d, h, mi, hundredths, ampm] = m;
    const hour = (Number(h) % 12) + (ampm === 'PM' ? 12 : 0);
    return Date.UTC(Number(y), Number(mo) - 1, Number(d), hour, Number(mi), 0, Number(hundredths) * 10);
}

/** Whether two dates (either form) fall in the same minute, the most InvokeDB reads back. */
export function same_minute(a, b) {
    const x = parse_db_date(a);
    const y = parse_db_date(b);
    if (Number.isNaN(x) || Number.isNaN(y)) return false;
    return Math.floor(x / MINUTE) === Math.floor(y / MINUTE);
}
