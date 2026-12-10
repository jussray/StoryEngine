import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';

import { createRouter } from '../lib/miniRouter.js';
import { configureSessionStore, requestContext, requireAuth, enforceWorkspaceAccess } from '../lib/securityContext.js';
import { publicAccountProductionEnabled } from '../lib/publicAccountIdentity.js';
import authSessionRoutes, { isPublicAccountLogin } from '../routes/authSession.js';

const validEnv = {
  NODE_ENV: 'production',
  STORYENGINE_PUBLIC_AUTH_PRODUCTION: 'true',
  STORYENGINE_SUPABASE_PROJECT_REF: 'tarnmxcjpvaxapnjnesf',
  SUPABASE_URL: 'https://tarnmxcjpvaxapnjnesf.supabase.co',
  STORYENGINE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_synthetic'
};

test('production public login is explicitly opted in and bound to the fixed project', () => {
  assert.equal(publicAccountProductionEnabled(validEnv), true);
  assert.equal(publicAccountProductionEnabled({...validEnv, NODE_ENV: 'development'}), false);
  assert.equal(publicAccountProductionEnabled({...validEnv, STORYENGINE_PUBLIC_AUTH_PRODUCTION: 'false'}), false);
  assert.equal(publicAccountProductionEnabled({...validEnv, SUPABASE_URL:'https://other.example'}), false);
  assert.equal(publicAccountProductionEnabled({...validEnv, STORYENGINE_SUPABASE_PUBLISHABLE_KEY:'sb_secret_synthetic'}), false);
});

test('production login rejects cross-site attempts and exchanges only verified identity for a durable session', async () => {
  const prior = Object.fromEntries(Object.keys(validEnv).map(key => [key, process.env[key]]));
  Object.assign(process.env, validEnv);
  const db = new DatabaseSync(':memory:');
  configureSessionStore(db);
  let calls = 0;
  const router = createRouter({maxBodyBytes:4096});
  router.use('/api', requestContext);
  router.use('/api', (req, res, next) =>
    isPublicAccountLogin(req, new URL(req.url, 'http://localhost').pathname)
      ? next() : requireAuth(req, res, next));
  authSessionRoutes(router, {authenticate: async (email, password) => {
    calls += 1;
    if (email !== 'reader@example.test' || password !== 'synthetic-password') return null;
    return {actor_id:'supabase:123e4567-e89b-42d3-a456-426614174000',
      tenant_id:'supabase:123e4567-e89b-42d3-a456-426614174000',
      role:'creator',principal_type:'human',workspace_ids:[]};
  }});
  const server = createServer((req,res) => router.handle(req,res));
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const url = 'http://127.0.0.1:' + server.address().port;
    const send = (origin, headers={}) => fetch(url + '/api/auth/public-account/login', {
      method:'POST', headers:{'content-type':'application/json','origin':origin,...headers},
      body:JSON.stringify({email:'reader@example.test',password:'synthetic-password'})
    });
    assert.equal((await send('https://untrusted.example')).status, 403);
    assert.equal((await send('https://storyengine.jussco.company',{'sec-fetch-site':'cross-site'})).status, 403);
    assert.equal((await send('')).status, 403);
    assert.equal(calls, 0);

    const verified = await send('https://storyengine.jussco.company', {'sec-fetch-site':'same-origin'});
    assert.equal(verified.status, 201);
    const cookie = verified.headers.get('set-cookie');
    assert.match(cookie, /^l99_session=/);
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /Secure/);
    assert.match(cookie, /SameSite=Strict/);
    assert.equal(calls,1);
    assert.deepEqual(await verified.json(),{authenticated:true});

    const me = await fetch(url + '/api/auth/me', {headers:{cookie}});
    assert.equal(me.status,200);
    const session = (await me.json()).session;
    assert.equal(session.role,'creator');
    assert.equal(session.tenant_id,'supabase:123e4567-e89b-42d3-a456-426614174000');
  } finally {
    await new Promise(resolve => server.close(resolve));
    db.close();
    for (const [key, value] of Object.entries(prior)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});

test('two production account cookies cannot read or create in each other’s workspaces', async () => {
  const prior = Object.fromEntries(Object.keys(validEnv).map(key => [key, process.env[key]]));
  Object.assign(process.env, validEnv);
  const db = new DatabaseSync(':memory:');
  configureSessionStore(db);
  db.exec(`
    CREATE TABLE stories (workspace_id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL);
    CREATE TABLE workspace_memberships (
      workspace_id TEXT NOT NULL, tenant_id TEXT NOT NULL, actor_id TEXT NOT NULL
    );
  `);
  const users = [
    {email:'account-a@example.test', id:'123e4567-e89b-42d3-a456-426614174000',workspace:'work-a'},
    {email:'account-b@example.test', id:'123e4567-e89b-42d3-a456-426614174001',workspace:'work-b'}
  ];
  for (const u of users) {
    const tenant = 'supabase:' + u.id;
    db.prepare('INSERT INTO stories (workspace_id,tenant_id) VALUES (?,?)').run(u.workspace,tenant);
    db.prepare('INSERT INTO workspace_memberships (workspace_id,tenant_id,actor_id) VALUES (?,?,?)')
      .run(u.workspace,tenant,tenant);
  }
  const router = createRouter({maxBodyBytes:4096});
  router.use('/api', requestContext);
  router.use('/api', (req,res,next)=>{req.db=db;next();});
  router.use('/api', (req,res,next)=>
    isPublicAccountLogin(req,new URL(req.url,'http://localhost').pathname)
      ? next() : requireAuth(req,res,next));
  router.use('/api', (req,res,next)=>
    isPublicAccountLogin(req,new URL(req.url,'http://localhost').pathname)
      ? next() : enforceWorkspaceAccess(req,res,next));
  authSessionRoutes(router,{authenticate:async(email,password)=>{
    const u=users.find(row=>row.email===email);
    if(!u||password!=='synthetic-password')return null;
    const identity='supabase:'+u.id;
    return {actor_id:identity,tenant_id:identity,role:'creator',principal_type:'human',workspace_ids:[]};
  }});
  router.get('/api/workspace-probe',(req,res)=>{
    res.writeHead(200,{'Content-Type':'application/json'});
    res.end(JSON.stringify({workspace_id:req.query?.workspace_id,tenant_id:req.auth?.tenant_id}));
  });
  const server=createServer((req,res)=>router.handle(req,res));
  try{
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const origin='http://127.0.0.1:'+server.address().port;
    const cookies=[];
    for(const u of users){
      const response=await fetch(origin+'/api/auth/public-account/login',{
        method:'POST',
        headers:{'content-type':'application/json',origin:'https://storyengine.jussco.company','sec-fetch-site':'same-origin'},
        body:JSON.stringify({email:u.email,password:'synthetic-password'})
      });
      assert.equal(response.status,201);
      cookies.push(response.headers.get('set-cookie'));
    }
    assert.notEqual(cookies[0],cookies[1]);
    for(let i=0;i<users.length;i++){
      for(let j=0;j<users.length;j++){
        const url=origin+'/api/workspace-probe?workspace_id='+encodeURIComponent(users[j].workspace);
        const result=await fetch(url,{headers:{cookie:cookies[i]}});
        assert.equal(result.status,i===j?200:403,
          `account ${i} versus workspace ${j}`);
        if(i===j)assert.equal((await result.json()).tenant_id,'supabase:'+users[i].id);
      }
    }
    process.env.STORYENGINE_PUBLIC_AUTH_PRODUCTION='false';
    for(const cookie of cookies){
      const revoked=await fetch(origin+'/api/auth/me',{headers:{cookie}});
      assert.equal(revoked.status,401,'feature-off invalidates both account sessions');
    }
  }finally{
    await new Promise(resolve=>server.close(resolve));
    db.close();
    for(const [key,value] of Object.entries(prior)){
      if(value===undefined)delete process.env[key];else process.env[key]=value;
    }
  }
});
