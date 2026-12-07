import test from 'node:test';
import assert from 'node:assert/strict';
import { resolvePublicAuthTarget, verifyPublicAccount } from '../lib/publicAccountIdentity.js';

const ref = 'abcdefghijklmnopqrst';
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
