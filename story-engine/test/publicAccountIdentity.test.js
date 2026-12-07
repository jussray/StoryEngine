import test from 'node:test';
import assert from 'node:assert/strict';
import { authenticatePublicAccountPassword, resolvePublicAuthTarget, verifyPublicAccount } from '../lib/publicAccountIdentity.js';

const ref = 'tarnmxcjpvaxapnjnesf';
const env = {
  STORYENGINE_SUPABASE_PROJECT_REF: ref,
  SUPABASE_URL: `https://${ref}.supabase.co`,
  STORYENGINE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test'
};
const id = '123e4567-e89b-42d3-a456-426614174000';

test('auth configuration fails closed and cannot accept a service key or arbitrary origin', () => {
  assert.equal(resolvePublicAuthTarget({}), null);
  assert.equal(resolvePublicAuthTarget({...env, SUPABASE_URL: 'https://wrong.example'}), null);
  assert.equal(resolvePublicAuthTarget({...env, STORYENGINE_SUPABASE_PUBLISHABLE_KEY: 'sb_secret_test'}), null);
  assert.equal(resolvePublicAuthTarget(env).origin, env.SUPABASE_URL);
  for (const otherRef of ['tbsevonvegdnlyjgplmm', 'oojzfmmywbvficgybaxd']) {
    assert.equal(resolvePublicAuthTarget({...env, STORYENGINE_SUPABASE_PROJECT_REF: otherRef, SUPABASE_URL: `https://${otherRef}.supabase.co`}), null);
  }
});

test('verified provider user maps only to an isolated creator identity, ignoring supplied roles', async () => {
  const identity = await verifyPublicAccount('synthetic-token', {env, fetchImpl: async (url, options) => {
    assert.equal(url, env.SUPABASE_URL + '/auth/v1/user');
    assert.equal(options.headers.Authorization, 'Bearer synthetic-token');
    assert.equal(options.redirect, 'error');
    return Response.json({id, email_confirmed_at: '2026-12-07T00:00:00Z', is_anonymous: false,
      user_metadata: {role:'administrator', tenant_id:'founder'}, app_metadata: {role:'administrator'}});
  }});
  assert.deepEqual(identity, {actor_id: 'supabase:' + id, tenant_id: 'supabase:' + id, role: 'creator', principal_type: 'human', workspace_ids: []});
});

test('missing provider, unverified email, anonymous identity and provider errors deny authentication', async () => {
  assert.equal(await verifyPublicAccount('token', {env:{}, fetchImpl: async () => assert.fail('unexpected provider call')}), null);
  for (const user of [{id,is_anonymous:true,email_confirmed_at:'2026-12-07'}, {id,is_anonymous:false}, {id:'founder',is_anonymous:false,email_confirmed_at:'2026-12-07'}]) {
    assert.equal(await verifyPublicAccount('token', {env, fetchImpl:async()=>Response.json(user)}), null);
  }
  assert.equal(await verifyPublicAccount('token', {env, fetchImpl:async()=>new Response('',{status:401})}), null);
  assert.equal(await verifyPublicAccount('token', {env, fetchImpl:async()=>{throw new Error('provider unavailable')}}), null);
});

test('password exchange verifies the issued token on the configured project and returns identity only', async () => {
  const calls = [];
  const result = await authenticatePublicAccountPassword(' Reader@example.test ', ' synthetic password ', {env, fetchImpl: async (url, opts) => {
    calls.push(url);
    assert.equal(opts.redirect, 'error');
    assert.equal(opts.headers.apikey, env.STORYENGINE_SUPABASE_PUBLISHABLE_KEY);
    if (opts.method === 'POST') {
      assert.deepEqual(JSON.parse(opts.body), {email:'Reader@example.test', password:' synthetic password '});
      return Response.json({access_token:'synthetic-token', refresh_token:'not-returned', user:{id:'untrusted'}});
    }
    assert.equal(opts.headers.Authorization, 'Bearer synthetic-token');
    return Response.json({id, email_confirmed_at:'2026-12-07T00:00:00Z', is_anonymous:false, factors:[]});
  }});
  assert.deepEqual(calls, [env.SUPABASE_URL + '/auth/v1/token?grant_type=password', env.SUPABASE_URL + '/auth/v1/user']);
  assert.deepEqual(result, {actor_id:'supabase:' + id, tenant_id:'supabase:' + id, role:'creator', principal_type:'human', workspace_ids:[]});
});

test('password exchange refuses malformed input before contacting the provider', async () => {
  let calls = 0;
  const fetchImpl = async () => { calls++; return new Response('', {status:500}); };
  assert.equal(await authenticatePublicAccountPassword('not-an-email', 'test', {env, fetchImpl}), null);
  assert.equal(await authenticatePublicAccountPassword('a@b.test', 'x'.repeat(1025), {env, fetchImpl}), null);
  assert.equal(await authenticatePublicAccountPassword('a@b.test', 'test', {env:{}, fetchImpl}), null);
  assert.equal(calls, 0);
});

test('password exchange never grants identity for provider rejection, unverified email, or enrolled MFA', async () => {
  for (const status of [401, 429, 503]) {
    assert.equal(await authenticatePublicAccountPassword('a@b.test', 'test', {env, fetchImpl:async () => new Response('', {status})}), null);
  }
  for (const extra of [{email_confirmed_at:null}, {factors:[{status:'verified'}]}, {factors:{}}]) {
    assert.equal(await authenticatePublicAccountPassword('a@b.test', 'test', {env, fetchImpl:async (_url, opts) =>
      opts.method === 'POST' ? Response.json({access_token:'synthetic'}) :
        Response.json({id, email_confirmed_at:'2026-12-07T00:00:00Z', is_anonymous:false, ...extra})
    }), null);
  }
});
