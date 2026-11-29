// Pure parts of signing in with GitHub (#38): the settings, the OAuth `state` check, the owner
// check and the session cookie, sealed with AES-GCM (Web Crypto) under a key from AUTH_SECRET.
// The routes are app/auth/*, the session read is lib/session.ts. Nothing here logs a token.

/** The session cookie: the login and the GitHub token, encrypted. */
export const SESSION_COOKIE = 'ac_session';
/** The OAuth `state`, kept while the browser is at GitHub. */
export const STATE_COOKIE = 'ac_oauth_state';
/** A session lasts 7 days. */
export const SESSION_SECONDS = 7 * 24 * 60 * 60;
/** The `state` cookie lasts 10 minutes. */
export const STATE_SECONDS = 10 * 60;
/** The only account that gets a session unless OWNER_LOGIN says otherwise. */
export const DEFAULT_OWNER = 'stevehetzl';
/** `public_repo`: enough to label issues in public repos, nothing private. */
export const OAUTH_SCOPE = 'public_repo';
/** AUTH_SECRET needs at least this many characters (`openssl rand -base64 32` gives 44). */
export const MIN_SECRET_LENGTH = 32;

const VERSION = 'v1';
const encoder = new TextEncoder();
const decoder = new TextDecoder();

/**
 * @typedef {{ client_id: string, client_secret: string, secret: string, owner: string }} AuthConfig
 * @typedef {{ login: string, token: string }} Session
 */

/**
 * The sign-in settings from the environment, or null when any is missing (then the app is
 * read-only and shows no Sign in link).
 * @param {Record<string, string | undefined>} env
 * @returns {AuthConfig | null}
 */
export function auth_config(env) {
    const client_id = (env.GITHUB_CLIENT_ID || '').trim();
    const client_secret = (env.GITHUB_CLIENT_SECRET || '').trim();
    const secret = env.AUTH_SECRET || '';
    if (!client_id || !client_secret || secret.length < MIN_SECRET_LENGTH) return null;
    const owner = (env.OWNER_LOGIN || '').trim() || DEFAULT_OWNER;
    return { client_id, client_secret, secret, owner };
}

/**
 * Whether a GitHub login is the owner's (GitHub logins are case-insensitive).
 * @param {unknown} login
 * @param {string} owner
 */
export function is_owner(login, owner) {
    return (
        typeof login === 'string' &&
        login !== '' &&
        typeof owner === 'string' &&
        login.toLowerCase() === owner.toLowerCase()
    );
}

/** A random `state` for one sign-in: 32 bytes, base64url. */
export function new_state() {
    return to_base64url(crypto.getRandomValues(new Uint8Array(32)));
}

/**
 * Whether the `state` GitHub sent back is the one in the cookie: both present, equal, compared
 * in constant time.
 * @param {string | null | undefined} expected the cookie's
 * @param {string | null | undefined} received the callback's `?state=`
 */
export function state_ok(expected, received) {
    if (typeof expected !== 'string' || typeof received !== 'string') return false;
    if (expected.length < 16 || expected.length !== received.length) return false;
    let diff = 0;
    for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ received.charCodeAt(i);
    return diff === 0;
}

/**
 * GitHub's authorize URL for this sign-in.
 * @param {{ client_id: string, state: string, redirect_uri: string }} o
 */
export function authorize_url({ client_id, state, redirect_uri }) {
    const url = new URL('https://github.com/login/oauth/authorize');
    url.searchParams.set('client_id', client_id);
    url.searchParams.set('redirect_uri', redirect_uri);
    url.searchParams.set('scope', OAUTH_SCOPE);
    url.searchParams.set('state', state);
    url.searchParams.set('allow_signup', 'false');
    return url.toString();
}

/**
 * Seal a session into a cookie value: `v1.<iv>.<ciphertext>` (base64url), AES-256-GCM, with
 * its expiry inside, so a copied cookie stops working after 7 days.
 * @param {Session} session
 * @param {string} secret AUTH_SECRET
 * @param {number} [now] ms
 */
export async function seal_session({ login, token }, secret, now = Date.now()) {
    const key = await session_key(secret);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const body = JSON.stringify({ login, token, exp: now + SESSION_SECONDS * 1000 });
    const sealed = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData: encoder.encode(SESSION_COOKIE) },
        key,
        encoder.encode(body)
    );
    return `${VERSION}.${to_base64url(iv)}.${to_base64url(new Uint8Array(sealed))}`;
}

/**
 * Open a session cookie: null when it's missing, tampered with, sealed under another secret,
 * expired, or not the owner's.
 * @param {string | null | undefined} value
 * @param {AuthConfig | null} config
 * @param {number} [now] ms
 * @returns {Promise<Session | null>}
 */
export async function open_session(value, config, now = Date.now()) {
    if (!config || typeof value !== 'string') return null;
    const parts = value.split('.');
    if (parts.length !== 3 || parts[0] !== VERSION) return null;
    try {
        const iv = from_base64url(parts[1]);
        if (iv.length !== 12) return null;
        const key = await session_key(config.secret);
        const plain = await crypto.subtle.decrypt(
            { name: 'AES-GCM', iv, additionalData: encoder.encode(SESSION_COOKIE) },
            key,
            from_base64url(parts[2])
        );
        const data = JSON.parse(decoder.decode(plain));
        if (!data || typeof data.token !== 'string' || !data.token) return null;
        if (typeof data.exp !== 'number' || data.exp <= now) return null;
        if (!is_owner(data.login, config.owner)) return null;
        return { login: data.login, token: data.token };
    } catch {
        return null;
    }
}

/**
 * The AES-256 key: SHA-256 of AUTH_SECRET.
 * @param {string} secret
 */
async function session_key(secret) {
    const raw = await crypto.subtle.digest('SHA-256', encoder.encode(secret));
    return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

/** @param {Uint8Array} bytes */
function to_base64url(bytes) {
    return Buffer.from(bytes).toString('base64url');
}

/** @param {string} text */
function from_base64url(text) {
    if (!/^[A-Za-z0-9_-]+$/.test(text)) throw new Error('not base64url');
    return new Uint8Array(Buffer.from(text, 'base64url'));
}
