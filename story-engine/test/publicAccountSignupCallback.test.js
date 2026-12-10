import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createPublicAccountFlowStore } from '../lib/publicAccountFlowStore.js';
import { confirmPublicAccountSignup } from '../lib/publicAccountSignupCallback.js';

const ref = 'tarnmxcjpvaxapnjnesf';
const origin = `https://${ref}.supabase.co`;
const env = { STORYENGINE_SUPABASE_PROJECT_REF: ref, SUPABASE_URL: origin, STORYENGINE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test' };
const code = '123e4567-e89b-42d3-a456-426614174001';
const verifier = 'v'.repeat(43);
const user = { id: '123e4567-e89b-42d3-a456-426614174000', is_anonymous: false, email_confirmed_at: '2026-12-09T00:00:00Z' };

async function fixture(run) {
  const db = new DatabaseSync(':memory:');
  try { await run(createPublicAccountFlowStore(db)); } finally { db.close(); }
}

function provider({ account = user, exchangeStatus = 200, logoutStatus = 204 } = {}) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    assert.equal(new URL(url).origin, origin);
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers.apikey, env.STORYENGINE_SUPABASE_PUBLISHABLE_KEY);
    if (url.endsWith('/token?grant_type=pkce')) return Response.json({ access_token: 'synthetic-access', refresh_token: 'synthetic-refresh' }, { status: exchangeStatus });
    assert.equal(options.headers.Authorization, 'Bearer synthetic-access');
    if (url.endsWith('/user')) return Response.json(account);
    if (url.endsWith('/logout?scope=local')) return new Response(null, { status: logoutStatus });
    assert.fail('unexpected provider request');
  };
  return { calls, fetchImpl };
}

test('signup confirmation consumes a browser transaction and returns no session or provider token', async () => fixture(async store => {
  const browserToken = store.begin('signup', verifier);
  const { calls, fetchImpl } = provider();
  assert.deepEqual(await confirmPublicAccountSignup({ store, browserToken, code }, { env, fetchImpl }), { confirmed: true });
  assert.deepEqual(calls.map(x => [x.url, x.options.method]), [[origin + '/auth/v1/token?grant_type=pkce', 'POST'], [origin + '/auth/v1/user', 'GET'], [origin + '/auth/v1/logout?scope=local', 'POST']]);
  assert.deepEqual(JSON.parse(calls[0].options.body), { auth_code: code, code_verifier: verifier });
  assert.deepEqual(await confirmPublicAccountSignup({ store, browserToken, code }, { env, fetchImpl }), { confirmed: false });
  assert.equal(calls.length, 3);
}));

test('malformed code, missing configuration, wrong browser and recovery flow never contact provider', async () => fixture(async store => {
  const signup = store.begin('signup', verifier);
  const recovery = store.begin('recovery', verifier);
  const { calls, fetchImpl } = provider();
  for (const [browserToken, authCode, config] of [[signup, 'bad', env], [signup, code, {}], ['x'.repeat(43), code, env], [recovery, code, env]]) {
    assert.deepEqual(await confirmPublicAccountSignup({ store, browserToken, code: authCode }, { env: config, fetchImpl }), { confirmed: false });
  }
  assert.equal(calls.length, 0);
  assert.equal(store.consume('signup', signup), verifier);
  assert.equal(store.consume('recovery', recovery), verifier);
}));

test('unverified identity still triggers local provider session cleanup', async () => fixture(async store => {
  const { calls, fetchImpl } = provider({ account: { ...user, email_confirmed_at: null } });
  assert.deepEqual(await confirmPublicAccountSignup({ store, browserToken: store.begin('signup', verifier), code }, { env, fetchImpl }), { confirmed: false });
  assert.equal(calls.length, 3);
  assert.ok(calls[2].url.endsWith('/logout?scope=local'));
}));

test('exchange rejection and cleanup failure do not report confirmation', async () => fixture(async store => {
  const rejected = provider({ exchangeStatus: 400 });
  assert.deepEqual(await confirmPublicAccountSignup({ store, browserToken: store.begin('signup', verifier), code }, { env, fetchImpl: rejected.fetchImpl }), { confirmed: false });
  assert.equal(rejected.calls.length, 1);
  const cleanup = provider({ logoutStatus: 503 });
  assert.deepEqual(await confirmPublicAccountSignup({ store, browserToken: store.begin('signup', verifier), code }, { env, fetchImpl: cleanup.fetchImpl }), { confirmed: false });
  assert.equal(cleanup.calls.length, 3);
}));
