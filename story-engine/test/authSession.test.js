import { createServer } from 'node:http';
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';

import { createRouter } from '../lib/miniRouter.js';
import { requestContext, requireAuth } from '../lib/securityContext.js';
import authSessionRoutes, { isLocalAccountLogin, isLoopbackAccountPreviewRequest } from '../routes/authSession.js';

function responseRecorder() {
  return {
    statusCode: null,
    headers: {},
    body: '',
    writableEnded: false,
    setHeader(name, value) { this.headers[String(name).toLowerCase()] = value; },
    writeHead(statusCode, headers = {}) {
      this.statusCode = statusCode;
      for (const [name, value] of Object.entries(headers)) this.setHeader(name, value);
    },
    end(chunk = '') {
      this.body += String(chunk);
      this.writableEnded = true;
    }
  };
}

function request(method, url, headers = {}) {
  const req = new EventEmitter();
  req.method = method;
  req.url = url;
  req.headers = headers;
  req.resume = () => {};
  return req;
}

function dispatch(router, method, url, headers = {}, body = null) {
  const req = request(method, url, headers);
  const res = responseRecorder();
  router.handle(req, res);
  if (method === 'POST' || method === 'PUT') {
    if (body !== null) req.emit('data', Buffer.from(JSON.stringify(body)));
    req.emit('end');
  }
  return { req, res };
}

function sessionRouter() {
  const router = createRouter({ maxBodyBytes: 4096 });
  router.use('/api', requestContext);
  router.use('/api', requireAuth);
  authSessionRoutes(router);
  return router;
}

test('session route mints opaque cookie, authenticates it, and logout revokes it', () => {
  const prior = process.env.L99_API_KEYS_JSON;
  process.env.L99_API_KEYS_JSON = JSON.stringify([{
    key: 'session-bootstrap-secret',
    actor_id: 'creator-a',
    tenant_id: 'tenant-a',
    role: 'creator',
    workspace_ids: ['workspace-a']
  }]);

  try {
    const router = sessionRouter();
    const minted = dispatch(
      router,
      'POST',
      '/api/auth/session',
      { 'x-api-key': 'session-bootstrap-secret', 'content-type': 'application/json' },
      {}
    ).res;

    assert.equal(minted.statusCode, 201);
    const cookie = minted.headers['set-cookie'];
    assert.match(cookie, /^l99_session=/);
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Strict/);
    assert.ok(!cookie.includes('session-bootstrap-secret'));
    const mintBody = JSON.parse(minted.body);
    assert.equal(mintBody.session.actor_id, 'creator-a');
    assert.equal(mintBody.session.role, 'creator');

    const me = dispatch(router, 'GET', '/api/auth/me', { cookie }).res;
    assert.equal(me.statusCode, 200);
    const meBody = JSON.parse(me.body);
    assert.equal(meBody.session.auth_type, 'session');
    assert.equal(meBody.session.actor_id, 'creator-a');

    const logout = dispatch(
      router,
      'POST',
      '/api/auth/logout',
      { cookie, 'content-type': 'application/json' },
      {}
    ).res;
    assert.equal(logout.statusCode, 200);
    assert.match(logout.headers['set-cookie'], /Max-Age=0/);

    const after = dispatch(router, 'GET', '/api/auth/me', { cookie }).res;
    assert.equal(after.statusCode, 401);
    assert.equal(JSON.parse(after.body).error, 'unauthorized');
  } finally {
    if (prior === undefined) delete process.env.L99_API_KEYS_JSON;
    else process.env.L99_API_KEYS_JSON = prior;
  }
});

test('session is invalidated when its originating credential is removed or downgraded', () => {
  const prior = process.env.L99_API_KEYS_JSON;
  const credential = {
    key: 'human-bootstrap-secret',
    actor_id: 'creator-human',
    tenant_id: 'tenant-a',
    role: 'creator',
    principal_type: 'human',
    workspace_ids: ['workspace-a']
  };
  process.env.L99_API_KEYS_JSON = JSON.stringify([credential]);

  try {
    const router = sessionRouter();
    const minted = dispatch(
      router,
      'POST',
      '/api/auth/session',
      { 'x-api-key': credential.key, 'content-type': 'application/json' },
      {}
    ).res;
    assert.equal(minted.statusCode, 201);
    const cookie = minted.headers['set-cookie'];
    assert.equal(dispatch(router, 'GET', '/api/auth/me', { cookie }).res.statusCode, 200);

    process.env.L99_API_KEYS_JSON = JSON.stringify([{
      ...credential,
      principal_type: 'service'
    }]);
    const downgraded = dispatch(router, 'GET', '/api/auth/me', { cookie }).res;
    assert.equal(downgraded.statusCode, 401);
    assert.equal(JSON.parse(downgraded.body).error, 'unauthorized');

    process.env.L99_API_KEYS_JSON = JSON.stringify([credential]);
    const reminted = dispatch(
      router,
      'POST',
      '/api/auth/session',
      { 'x-api-key': credential.key, 'content-type': 'application/json' },
      {}
    ).res;
    assert.equal(reminted.statusCode, 201);
    const newCookie = reminted.headers['set-cookie'];
    process.env.L99_API_KEYS_JSON = '[]';
    const removed = dispatch(router, 'GET', '/api/auth/me', { cookie: newCookie }).res;
    assert.equal(removed.statusCode, 401);
    assert.equal(JSON.parse(removed.body).error, 'unauthorized');
  } finally {
    if (prior === undefined) delete process.env.L99_API_KEYS_JSON;
    else process.env.L99_API_KEYS_JSON = prior;
  }
});

test('local account login is opt-in, origin-bound, and mints only a short opaque session', async () => {
  const env = {
    NODE_ENV: 'test',
    STORYENGINE_PUBLIC_AUTH_LOCAL_PREVIEW: 'true',
    STORYENGINE_SUPABASE_PROJECT_REF: 'iuxworqsqnyilbxrfctv',
    SUPABASE_URL: 'https://iuxworqsqnyilbxrfctv.supabase.co',
    STORYENGINE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test'
  };
  const prior = Object.fromEntries(Object.keys(env).map(k => [k, process.env[k]]));
  Object.assign(process.env, env);
  const router = createRouter({maxBodyBytes:4096});
  router.use('/api', requestContext);
  router.use('/api', (req, res, next) => {
    return isLocalAccountLogin(req, new URL(req.url, 'http://localhost').pathname) ? next() : requireAuth(req, res, next);
  });
  let calls = 0;
  authSessionRoutes(router, {authenticate: async (email, password) => {
    calls++;
    if (email !== 'reader@example.test' || password !== 'synthetic') return null;
    return { actor_id:'creator-local', tenant_id:'creator-local', role:'creator', principal_type:'human', workspace_ids:[] };
  }});
  router.get('/api/stories', (_req, res) => { res.writeHead(200); res.end('private'); });
  const server = createServer((req, res) => router.handle(req, res));
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const origin = 'http://127.0.0.1:' + server.address().port;
    const path = '/api/auth/public-account/login';
    const login = (headers = {}, body = {}) => fetch(origin + path, {
      method:'POST',
      headers: {'content-type':'application/json', origin, ...headers},
      body: JSON.stringify(body)
    });
    assert.equal((await login({origin:'https://example.test'})).status, 403);
    assert.equal((await login({'x-forwarded-for':'127.0.0.1'})).status, 403);
    assert.equal(calls, 0);
    assert.equal((await login()).status, 401);
    const verified = await login({}, {email:'reader@example.test', password:'synthetic', role:'administrator'});
    assert.equal(verified.status, 201);
    assert.equal(verified.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await verified.json(), {authenticated:true});
    const cookie = verified.headers.get('set-cookie');
    assert.match(cookie, /^l99_session=[A-Za-z0-9_-]+;.*HttpOnly; SameSite=Strict; Max-Age=\d+$/);
    assert.ok(Number(cookie.split('Max-Age=')[1]) <= 900);
    const me = () => fetch(origin + '/api/auth/me', {headers:{cookie}});
    assert.equal((await (await me()).json()).session.role, 'creator');
    assert.equal((await fetch(origin + '/api/stories', {headers:{cookie}})).status, 403);
    delete process.env.STORYENGINE_PUBLIC_AUTH_LOCAL_PREVIEW;
    assert.equal((await me()).status, 401);
    assert.equal((await login()).status, 401);
    process.env.STORYENGINE_PUBLIC_AUTH_LOCAL_PREVIEW = 'true';
    process.env.NODE_ENV = 'production';
    assert.equal((await login()).status, 401);
    assert.equal(calls, 2);
  } finally {
    await new Promise(resolve => server.close(resolve));
    for (const [key, value] of Object.entries(prior)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});


test('email preview rendering is limited to direct opted-in loopback requests', () => {
  const oldMode = process.env.NODE_ENV;
  const oldPreview = process.env.STORYENGINE_PUBLIC_AUTH_LOCAL_PREVIEW;
  try {
    process.env.NODE_ENV = 'test';
    process.env.STORYENGINE_PUBLIC_AUTH_LOCAL_PREVIEW = 'true';
    const req = {socket:{remoteAddress:'127.0.0.1'},headers:{host:'127.0.0.1:3000'}};
    assert.equal(isLoopbackAccountPreviewRequest(req), true);
    for (const name of ['forwarded','x-forwarded-for','x-forwarded-host','x-forwarded-proto']) {
      assert.equal(isLoopbackAccountPreviewRequest({...req,headers:{...req.headers,[name]:''}}), false);
    }
    assert.equal(isLoopbackAccountPreviewRequest({...req,headers:{host:'storyengine.example.test'}}), false);
    assert.equal(isLoopbackAccountPreviewRequest({...req,socket:{remoteAddress:'192.0.2.7'}}), false);
    process.env.NODE_ENV = 'production';
    assert.equal(isLoopbackAccountPreviewRequest(req), false);
  } finally {
    for (const [key,value] of [['NODE_ENV',oldMode],['STORYENGINE_PUBLIC_AUTH_LOCAL_PREVIEW',oldPreview]]) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
