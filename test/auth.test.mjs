import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    DEFAULT_OWNER,
    OAUTH_SCOPE,
    SESSION_SECONDS,
    auth_config,
    authorize_url,
    is_owner,
    new_state,
    open_session,
    seal_session,
    state_ok
} from '../lib/auth.mjs';

const SECRET = 'a'.repeat(44);
const ENV = { GITHUB_CLIENT_ID: 'Iv1.abc', GITHUB_CLIENT_SECRET: 'shh', AUTH_SECRET: SECRET };
const CONFIG = auth_config(ENV);
const NOW = Date.UTC(2026, 10, 29, 12);

test('auth_config needs all three settings and defaults the owner', () => {
    assert.deepEqual(CONFIG, {
        client_id: 'Iv1.abc',
        client_secret: 'shh',
        secret: SECRET,
        owner: DEFAULT_OWNER
    });
    assert.equal(auth_config({}), null);
    assert.equal(auth_config({ ...ENV, GITHUB_CLIENT_ID: ' ' }), null);
    assert.equal(auth_config({ ...ENV, GITHUB_CLIENT_SECRET: undefined }), null);
    assert.equal(auth_config({ ...ENV, AUTH_SECRET: undefined }), null);
    assert.equal(auth_config({ ...ENV, AUTH_SECRET: 'short' }), null);
    assert.equal(auth_config({ ...ENV, OWNER_LOGIN: ' someone ' })?.owner, 'someone');
});

test('is_owner compares logins case-insensitively and refuses anything else', () => {
    assert.equal(is_owner('stevehetzl', 'stevehetzl'), true);
    assert.equal(is_owner('SteveHetzl', 'stevehetzl'), true);
    assert.equal(is_owner('someone', 'stevehetzl'), false);
    assert.equal(is_owner('', 'stevehetzl'), false);
    assert.equal(is_owner(undefined, 'stevehetzl'), false);
    assert.equal(is_owner(42, 'stevehetzl'), false);
});

test('state_ok accepts the matching state and refuses a mismatch', () => {
    const state = new_state();
    assert.ok(state.length >= 40);
    assert.notEqual(new_state(), state);
    assert.equal(state_ok(state, state), true);
    assert.equal(state_ok(state, new_state()), false);
    assert.equal(state_ok(state, state.slice(0, -1) + (state.endsWith('A') ? 'B' : 'A')), false);
    assert.equal(state_ok(state, state + 'x'), false);
    assert.equal(state_ok(state, null), false);
    assert.equal(state_ok(undefined, state), false);
    assert.equal(state_ok('', ''), false);
});

test('authorize_url asks GitHub for public_repo with the state', () => {
    const url = new URL(
        authorize_url({
            client_id: 'Iv1.abc',
            state: 'xyz',
            redirect_uri: 'https://agent-evals-app.vercel.app/auth/callback'
        })
    );
    assert.equal(url.origin + url.pathname, 'https://github.com/login/oauth/authorize');
    assert.equal(url.searchParams.get('client_id'), 'Iv1.abc');
    assert.equal(url.searchParams.get('scope'), OAUTH_SCOPE);
    assert.equal(url.searchParams.get('state'), 'xyz');
    assert.equal(
        url.searchParams.get('redirect_uri'),
        'https://agent-evals-app.vercel.app/auth/callback'
    );
});

test('a sealed session opens to the login and token, and hides them', async () => {
    const value = await seal_session({ login: 'stevehetzl', token: 'gho_secret' }, SECRET, NOW);
    assert.match(value, /^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    assert.ok(!value.includes('gho_secret') && !value.includes('stevehetzl'));
    assert.ok(!Buffer.from(value.split('.')[2], 'base64url').toString().includes('gho_secret'));
    assert.deepEqual(await open_session(value, CONFIG, NOW + 1000), {
        login: 'stevehetzl',
        token: 'gho_secret'
    });
    // A fresh IV each time
    assert.notEqual(
        await seal_session({ login: 'stevehetzl', token: 'gho_secret' }, SECRET, NOW),
        value
    );
});

test('a tampered, foreign, expired or non-owner cookie gives no session', async () => {
    const value = await seal_session({ login: 'stevehetzl', token: 'gho_secret' }, SECRET, NOW);
    const [v, iv, body] = value.split('.');
    const bytes = Buffer.from(body, 'base64url');
    for (const i of [0, Math.floor(bytes.length / 2), bytes.length - 1]) {
        const flipped = Buffer.from(bytes);
        flipped[i] ^= 1;
        assert.equal(
            await open_session(`${v}.${iv}.${flipped.toString('base64url')}`, CONFIG, NOW),
            null
        );
    }
    const iv_bytes = Buffer.from(iv, 'base64url');
    iv_bytes[0] ^= 1;
    assert.equal(await open_session(`${v}.${iv_bytes.toString('base64url')}.${body}`, CONFIG, NOW), null);
    assert.equal(await open_session(`v2.${iv}.${body}`, CONFIG, NOW), null);
    assert.equal(await open_session(`${v}.${iv}`, CONFIG, NOW), null);
    assert.equal(await open_session(`${v}.${iv}.${body}!`, CONFIG, NOW), null);
    assert.equal(await open_session('garbage', CONFIG, NOW), null);
    assert.equal(await open_session('', CONFIG, NOW), null);
    assert.equal(await open_session(undefined, CONFIG, NOW), null);
    // Another secret
    assert.equal(
        await open_session(value, auth_config({ ...ENV, AUTH_SECRET: 'b'.repeat(44) }), NOW),
        null
    );
    // Not configured
    assert.equal(await open_session(value, null, NOW), null);
    // Expired after 7 days
    assert.equal(await open_session(value, CONFIG, NOW + SESSION_SECONDS * 1000), null);
    // The owner changed: the login is checked again
    assert.equal(
        await open_session(value, auth_config({ ...ENV, OWNER_LOGIN: 'someone' }), NOW),
        null
    );
    // A cookie sealed for someone else never opens
    const other = await seal_session({ login: 'someone', token: 'gho_x' }, SECRET, NOW);
    assert.equal(await open_session(other, CONFIG, NOW), null);
});
