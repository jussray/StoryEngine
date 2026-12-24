import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { authenticatePublicAccountPassword, preparePublicAccountEmailRequest, requestPublicAccountCode, verifyPublicAccountCode, resolvePublicAuthTarget, verifyPublicAccount } from '../lib/publicAccountIdentity.js';

const ref = 'iuxworqsqnyilbxrfctv';
const env = {
  STORYENGINE_SUPABASE_PROJECT_REF: ref,
  SUPABASE_URL: `https://${ref}.supabase.co`,
  STORYENGINE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test'
};
const id = '123e4567-e89b-42d3-a456-426614174000';
const syntheticPassword = () => 'x'.repeat(24);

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
  const result = await authenticatePublicAccountPassword(' Reader@example.test ', (' ' + syntheticPassword() + ' '), {env, fetchImpl: async (url, opts) => {
    calls.push(url);
    assert.equal(opts.redirect, 'error');
    assert.equal(opts.headers.apikey, env.STORYENGINE_SUPABASE_PUBLISHABLE_KEY);
    if (url.endsWith('/logout?scope=local')) {
      assert.equal(opts.method, 'POST');
      assert.equal(opts.headers.Authorization, 'Bearer synthetic-token');
      return new Response(null, {status:204});
    }
    if (opts.method === 'POST') {
      assert.deepEqual(JSON.parse(opts.body), {email:'Reader@example.test', password:(' ' + syntheticPassword() + ' ')});
      return Response.json({access_token:'synthetic-token', refresh_token:'not-returned', user:{id:'untrusted'}});
    }
    assert.equal(opts.headers.Authorization, 'Bearer synthetic-token');
    return Response.json({id, email:'reader@example.test', email_confirmed_at:'2026-12-07T00:00:00Z', is_anonymous:false, factors:[]});
  }});
  assert.deepEqual(calls, [env.SUPABASE_URL + '/auth/v1/token?grant_type=password', env.SUPABASE_URL + '/auth/v1/user', env.SUPABASE_URL + '/auth/v1/logout?scope=local']);
  assert.deepEqual(result, {actor_id:'supabase:' + id, tenant_id:'supabase:' + id, role:'creator', principal_type:'human', workspace_ids:[]});
});

test('password exchange refuses malformed input before contacting the provider', async () => {
  let calls = 0;
  const fetchImpl = async () => { calls++; return new Response('', {status:500}); };
  assert.equal(await authenticatePublicAccountPassword('not-an-email', syntheticPassword(), {env, fetchImpl}), null);
  assert.equal(await authenticatePublicAccountPassword('a@b.test', 'x'.repeat(1025), {env, fetchImpl}), null);
  assert.equal(await authenticatePublicAccountPassword('a@b.test', syntheticPassword(), {env:{}, fetchImpl}), null);
  assert.equal(calls, 0);
});

test('password exchange never grants identity for provider rejection, unverified email, or enrolled MFA', async () => {
  for (const status of [401, 429, 503]) {
    assert.equal(await authenticatePublicAccountPassword('a@b.test', syntheticPassword(), {env, fetchImpl:async () => new Response('', {status})}), null);
  }
  for (const extra of [{email_confirmed_at:null}, {factors:[{status:'verified'}]}, {factors:{}}]) {
    assert.equal(await authenticatePublicAccountPassword('a@b.test', syntheticPassword(), {env, fetchImpl:async (_url, opts) =>
      opts.method === 'POST' ? Response.json({access_token:'synthetic'}) :
        Response.json({id, email:'a@b.test', email_confirmed_at:'2026-12-07T00:00:00Z', is_anonymous:false, ...extra})
    }), null);
  }
});

test('signup and recovery prepare distinct PKCE email requests with fixed StoryEngine callback targets', () => {
  const signup = preparePublicAccountEmailRequest('signup', {email:' Reader@example.test ', password:syntheticPassword()}, {env});
  const recovery = preparePublicAccountEmailRequest('recovery', {email:'reader@example.test'}, {env});
  assert.equal(new URL(signup.url).origin, env.SUPABASE_URL);
  assert.equal(new URL(signup.url).pathname, '/auth/v1/signup');
  assert.equal(new URL(recovery.url).pathname, '/auth/v1/recover');
  assert.equal(new URL(signup.url).searchParams.get('redirect_to'), 'https://storyengine.jussco.company/auth/confirm');
  assert.equal(new URL(recovery.url).searchParams.get('redirect_to'), 'https://storyengine.jussco.company/auth/reset');
  assert.equal(signup.body.email, 'Reader@example.test');
  assert.equal(signup.body.code_challenge_method, 's256');
  assert.match(signup.body.code_challenge, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(signup.verifier, recovery.verifier);
  assert.notEqual(signup.body.code_challenge, signup.verifier);
  assert.equal('password' in recovery.body, false);
  assert.equal('verifier' in signup.body, false);
  assert.equal(preparePublicAccountEmailRequest('recovery', {email:'bad'}, {env}), null);
  assert.equal(preparePublicAccountEmailRequest('signup', {email:'reader@example.test',password:''}, {env}), null);
  assert.equal(preparePublicAccountEmailRequest('recovery', {email:'reader@example.test'}, {env:{}}), null);
});

test('two confirmed creator accounts never inherit each other’s tenant, role, or workspace grants', async () => {
  const otherId = '123e4567-e89b-42d3-a456-426614174001';
  const verify = userId => verifyPublicAccount('synthetic-token', {env, fetchImpl:async()=>Response.json({
    id:userId,is_anonymous:false,email_confirmed_at:'2026-12-07T00:00:00Z',
    user_metadata:{tenant_id:'supabase:'+id,role:'administrator',workspace_ids:['*']}
  })});
  const [a,b] = await Promise.all([verify(id),verify(otherId)]);
  assert.notEqual(a.tenant_id,b.tenant_id);
  assert.notEqual(a.actor_id,b.actor_id);
  for (const account of [a,b]) {
    assert.equal(account.role,'creator');
    assert.deepEqual(account.workspace_ids,[]);
  }
});

test('temporary provider session is closed even when creator verification fails', async () => {
  for (const invalidUser of [{email_confirmed_at:null}, {factors:[{status:'verified'}]}]) {
    const fixturePassword = randomUUID(); // Generated solely for the mocked provider.
    let submittedPassword;
    const calls = [];
    const fetchImpl = async (url, opts) => {
      calls.push(url);
      if (url.endsWith('grant_type=password')) {
        submittedPassword = JSON.parse(opts.body).password;
        return Response.json({access_token:'synthetic'});
      }
      if (url.endsWith('/user')) return Response.json({id,email:'a@b.test',is_anonymous:false,email_confirmed_at:'2026-12-07', ...invalidUser});
      assert.equal(opts.headers.Authorization,'Bearer synthetic');
      return new Response(null,{status:204});
    };
    assert.equal(await authenticatePublicAccountPassword('a@b.test',fixturePassword,{env,fetchImpl}),null);
    assert.equal(submittedPassword, fixturePassword);
    assert.equal(calls.at(-1),env.SUPABASE_URL + '/auth/v1/logout?scope=local');
  }
});

test('failed temporary session cleanup never grants a local creator identity', async () => {
  for (const throws of [false,true]) {
    const fixturePassword = randomUUID(); // Generated solely for the mocked provider.
    let submittedPassword;
    const calls = [];
    const fetchImpl = async (url, opts) => {
      calls.push(url);
      if (url.endsWith('grant_type=password')) {
        submittedPassword = JSON.parse(opts.body).password;
        return Response.json({access_token:'synthetic'});
      }
      if (url.endsWith('/user')) return Response.json({id,email:'a@b.test',is_anonymous:false,email_confirmed_at:'2026-12-07',factors:[]});
      if (throws) throw Error('transport unavailable');
      return new Response(null,{status:503});
    };
    assert.equal(await authenticatePublicAccountPassword('a@b.test',fixturePassword,{env,fetchImpl}),null);
    assert.equal(submittedPassword, fixturePassword);
    assert.deepEqual(calls, [env.SUPABASE_URL + '/auth/v1/token?grant_type=password', env.SUPABASE_URL + '/auth/v1/user', env.SUPABASE_URL + '/auth/v1/logout?scope=local']);
  }
});

test('Chief pattern: code request never creates an account; verify maps confirmed user only', async () => {
  let body;
  assert.equal(await requestPublicAccountCode('a@b.test', {env, fetchImpl: async (url, opts) => {
    assert.equal(url, env.SUPABASE_URL + '/auth/v1/otp'); body = JSON.parse(opts.body);
    return Response.json({});
  }}), true);
  assert.deepEqual(body, {email: 'a@b.test', create_user: false});
  const identity = await verifyPublicAccountCode('a@b.test', '123456', {env, fetchImpl: async (url, opts) => {
    if (url.endsWith('/auth/v1/verify')) {
      assert.deepEqual(JSON.parse(opts.body), {email: 'a@b.test', token: '123456', type: 'email'});
      return Response.json({access_token: 'synthetic-token'});
    }
    if (url.endsWith('/auth/v1/user')) return Response.json({id, email:'a@b.test', is_anonymous: false, email_confirmed_at: '2026-12-07'});
    assert.equal(url, env.SUPABASE_URL + '/auth/v1/logout?scope=local');
    assert.equal(opts.headers.Authorization, 'Bearer synthetic-token');
    return new Response(null, {status:204});
  }});
  assert.equal(identity.role, 'creator');
  assert.equal(await verifyPublicAccountCode('a@b.test', 'bad', {env, fetchImpl: async () => assert.fail('no call')}), null);
  assert.equal(await requestPublicAccountCode('a@b.test', {env: {}, fetchImpl: async () => assert.fail('no call')}), false);
});

test('code exchange refuses additional factors and requires scoped upstream session cleanup', async () => {
  const cases = [
    {user:{factors:[{status:'verified'}]}, cleanup:204},
    {user:{factors:'unexpected'}, cleanup:204},
    {user:{is_anonymous:true}, cleanup:204},
    {user:{email_confirmed_at:null}, cleanup:204},
    {user:{factors:[]}, cleanup:503},
    {user:{factors:[]}, cleanup:'throw'}
  ];
  for (const fixture of cases) {
    const calls=[];
    const identity=await verifyPublicAccountCode('a@b.test','123456',{env,fetchImpl:async (url,opts)=>{
      calls.push(url);
      if(url.endsWith('/auth/v1/verify'))return Response.json({access_token:'synthetic-token'});
      if(url.endsWith('/auth/v1/user'))return Response.json({id,email:'a@b.test',is_anonymous:false,email_confirmed_at:'2026-12-07',...fixture.user});
      assert.equal(opts.headers.Authorization,'Bearer synthetic-token');
      if(fixture.cleanup==='throw')throw Error('fixture logout error');
      return new Response(null,{status:fixture.cleanup});
    }});
    assert.equal(identity,null,JSON.stringify(fixture));
    assert.deepEqual(calls,['/auth/v1/verify','/auth/v1/user','/auth/v1/logout?scope=local'].map(path=>env.SUPABASE_URL+path));
  }
});

for (const flow of ['password','code']) {
  test(flow + ' rejects a confirmed provider identity whose email differs or is missing', async () => {
    for (const email of ['another@example.test', undefined, 'not-an-email']) {
      const calls=[];
      const fetchImpl=async (url,opts)=>{
        calls.push(url);
        if(url.endsWith('grant_type=password') || url.endsWith('/auth/v1/verify'))
          return Response.json({access_token:'synthetic-receipt-token'});
        if(url.endsWith('/auth/v1/user'))
          return Response.json({id,email,is_anonymous:false,email_confirmed_at:'2026-12-07T00:00:00Z',factors:[]});
        assert.equal(opts.headers.Authorization,'Bearer synthetic-receipt-token');
        return new Response(null,{status:204});
      };
      const identity=flow==='password'
        ? await authenticatePublicAccountPassword('qa@example.test',syntheticPassword(),{env,fetchImpl})
        : await verifyPublicAccountCode('qa@example.test','123456',{env,fetchImpl});
      assert.equal(identity,null);
      assert.equal(calls.at(-1),env.SUPABASE_URL + '/auth/v1/logout?scope=local');
    }
  });
  test(flow + ' permits a case-normalized matching verified provider email and cleans its temporary session', async () => {
    const calls=[];
    const fetchImpl=async(url,opts)=>{
      calls.push(url);
      if(url.endsWith('grant_type=password') || url.endsWith('/auth/v1/verify'))
        return Response.json({access_token:'synthetic-receipt-token'});
      if(url.endsWith('/auth/v1/user'))
        return Response.json({id,email:'qa@example.test',is_anonymous:false,email_confirmed_at:'2026-12-07T00:00:00Z',factors:[]});
      assert.equal(opts.headers.Authorization,'Bearer synthetic-receipt-token');
      return new Response(null,{status:204});
    };
    const identity=flow==='password'
      ? await authenticatePublicAccountPassword(' QA@example.test ',syntheticPassword(),{env,fetchImpl})
      : await verifyPublicAccountCode(' QA@example.test ','123456',{env,fetchImpl});
    assert.equal(identity?.actor_id,'supabase:'+id);
    assert.equal(calls.at(-1),env.SUPABASE_URL + '/auth/v1/logout?scope=local');
  });
}
