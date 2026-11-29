import { createHash, timingSafeEqual } from 'node:crypto';
import { refresh_board_copy } from '@/lib/data';

/**
 * POST /api/boards/refresh (#77): the Mac mini's pinger calls this every minute so Work's copy
 * of the boards stays current when nobody is looking. It needs `Authorization: Bearer
 * <BOARDS_REFRESH_SECRET>`; anyone else gets 401 (and without the secret set, everyone does).
 * The call is recorded (`board_sync.pinged_at`) even when another refresh is already running.
 */
export async function POST(req: Request) {
    if (!authorized(req.headers.get('authorization'))) {
        return Response.json({ error: 'unauthorized' }, { status: 401 });
    }
    try {
        return Response.json(await refresh_board_copy({ force: true }));
    } catch (e) {
        return Response.json({ ran: false, error: e instanceof Error ? e.message : String(e) }, { status: 502 });
    }
}

function authorized(header: string | null): boolean {
    const secret = process.env.BOARDS_REFRESH_SECRET || '';
    if (secret.length < 32 || !header?.startsWith('Bearer ')) return false;
    // Compare digests, so the comparison takes the same time whatever the lengths
    const digest = (v: string) => createHash('sha256').update(v).digest();
    return timingSafeEqual(digest(header.slice(7)), digest(secret));
}
