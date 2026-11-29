import 'server-only';
import { cookies } from 'next/headers';
import { auth_config, open_session, SESSION_COOKIE } from '@/lib/auth.mjs';

export interface Session {
    login: string;
    token: string;
}

/** The sign-in settings (#38), or null when the env vars aren't set: then the app is read-only. */
export function sign_in_config() {
    return auth_config(process.env);
}

/**
 * Who is signed in: `{ login, token }` when the session cookie opens and is the owner's, else
 * null. The token is for server-side GitHub calls only: never pass it to a client component.
 */
export async function session(): Promise<Session | null> {
    const config = sign_in_config();
    if (!config) return null;
    const value = (await cookies()).get(SESSION_COOKIE)?.value;
    return open_session(value, config);
}
