import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { EventEmitter } from 'node:events';
import { createRouter } from '../lib/miniRouter.js';
import { configureSessionStore, requireAuth, requestContext, enforceWorkspaceAccess } from '../lib/securityContext.js';
import authSessionRoutes, { isPublicAccountLogin, isPublicAccountFrontdoorRequest } from '../routes/authSession.js';

const canonical = 'https://storyengine.jussco.company';
const project = 'tarnmxcjpvaxapnjnesf';
const config = {
  NODE_ENV:'production', STORYENGINE_PUBLIC_ACCOUNT_LOGIN:'enabled',
  STORYENGINE_SUPABASE_PROJECT_REF:project,
  SUPABASE_URL:`https://${project}.supabase.co`,
  STORYENGINE_SUPABASE_PUBLISHABLE_KEY:'sb_publishable_fixture'
};

async function dispatch(router, method, path, headers = {}, body = null) {
  return new Promise((resolve, reject) => {
    const req = new EventEmitter();
    req.method = method;
    req.url = path;
    req.headers = headers;
    req.resume = () => {};
    const state = { headers:{}, status:0, body:'' };
    const res = {
      writableEnded:false,
      setHeader(name,value) { state.headers[name.toLowerCase()] = value; },
      writeHead(status,headers={}) { state.status=status; for(const [k,v] of Object.entries(headers)) this.setHeader(k,v); },
      end(payload='') { state.body+=String(payload); this.writableEnded=true; resolve(state); }
    };
    try {
      router.handle(req,res);
      if(method==='POST') {
        req.emit('data', Buffer.from(JSON.stringify(body || {})));
        req.emit('end');
      }
    } catch(error){ reject(error); }
  });
}

test('public account login stays disabled until explicitly enabled, then uses verified isolated creator identity', async () => {
  const keys = Object.keys(config);
  const previous = Object.fromEntries(keys.map(k=>[k,process.env[k]]));
  const db = new DatabaseSync(':memory:');
  try {
    Object.assign(process.env,config);
    configureSessionStore(db);
    db.exec(`CREATE TABLE stories (workspace_id TEXT NOT NULL, tenant_id TEXT NOT NULL);
      CREATE TABLE workspace_memberships (workspace_id TEXT NOT NULL, tenant_id TEXT NOT NULL, actor_id TEXT NOT NULL);`);
    for (const suffix of ['a', 'b']) {
      const tenant = 'supabase:creator-' + suffix;
      const workspace = 'workspace-' + suffix;
      db.prepare('INSERT INTO stories (workspace_id, tenant_id) VALUES (?,?)').run(workspace, tenant);
      db.prepare('INSERT INTO workspace_memberships (workspace_id, tenant_id, actor_id) VALUES (?,?,?)')
        .run(workspace, tenant, tenant);
    }
    let calls=0;
    const router=createRouter({maxBodyBytes:4096});
    router.use('/api',requestContext);
    router.use('/api',(req,res,next)=>{req.db=db;next();});
    router.use('/api',(req,res,next)=>{
      const path=new URL(req.url,'http://localhost').pathname;
      return isPublicAccountLogin(req,path)?next():requireAuth(req,res,next);
    });
    router.use('/api', (req,res,next)=>{
      const path=new URL(req.url,'http://localhost').pathname;
      return isPublicAccountLogin(req,path)?next():enforceWorkspaceAccess(req,res,next);
    });
    router.get('/api/private', (_req,res)=>{res.writeHead(200);res.end('authorized');});
    authSessionRoutes(router,{authenticate:async(email,password)=>{
      calls++;
      if(password!=='verified-password' || !['creator-a@example.test','creator-b@example.test'].includes(email)) return null;
      const who=email.startsWith('creator-a')?'creator-a':'creator-b';
      return {actor_id:'supabase:'+who,tenant_id:'supabase:'+who,role:'creator',principal_type:'human',workspace_ids:[]};
    }});
    const headers={host:'storyengine.jussco.company',origin:canonical,'content-type':'application/json','sec-fetch-site':'same-origin'};
    const path='/api/auth/public-account/login';
    delete process.env.STORYENGINE_PUBLIC_ACCOUNT_LOGIN;
    assert.equal(isPublicAccountLogin({method:'POST'},path),false);
    assert.equal((await dispatch(router,'POST',path,headers,{email:'creator-a@example.test',password:'verified-password'})).status,401);
    assert.equal(calls,0);

    process.env.STORYENGINE_PUBLIC_ACCOUNT_LOGIN='enabled';
    assert.equal(isPublicAccountLogin({method:'POST'},path),true);
    assert.equal(isPublicAccountFrontdoorRequest({headers}),true);
    assert.equal(isPublicAccountFrontdoorRequest({headers:{host:'attacker.example'}}),false);
    assert.equal((await dispatch(router,'POST',path,{...headers,origin:'https://attacker.example'},{email:'creator-a@example.test',password:'verified-password'})).status,403);
    assert.equal((await dispatch(router,'POST',path,{...headers,'content-type':'text/plain'},{email:'creator-a@example.test',password:'verified-password'})).status,403);
    assert.equal((await dispatch(router,'POST',path,{...headers,'x-api-key':'wrong-credential'},{email:'creator-a@example.test',password:'verified-password'})).status,403);
    assert.equal(calls,0);

    const login=async email=>dispatch(router,'POST',path,headers,{email,password:'verified-password',role:'administrator',tenant_id:'founder'});
    const a=await login('creator-a@example.test');
    const b=await login('creator-b@example.test');
    assert.equal(a.status,201);
    assert.equal(b.status,201);
    assert.equal(calls,2);
    for(const response of [a,b]){
      assert.match(response.headers['set-cookie'],/^l99_session=[A-Za-z0-9_-]+;/);
      assert.match(response.headers['set-cookie'],/HttpOnly; SameSite=Strict; Max-Age=\d+; Secure/);
      assert.ok(Number(response.headers['set-cookie'].split('Max-Age=')[1].split(';')[0])<=900);
      assert.deepEqual(JSON.parse(response.body),{authenticated:true});
    }
    const cookie=r=>r.headers['set-cookie'].split(';')[0];
    const meA=await dispatch(router,'GET','/api/auth/me',{cookie:cookie(a)});
    const meB=await dispatch(router,'GET','/api/auth/me',{cookie:cookie(b)});
    assert.equal(meA.status,200);
    assert.equal(meB.status,200);
    assert.equal(JSON.parse(meA.body).session.role,'creator');
    assert.notEqual(JSON.parse(meA.body).session.tenant_id,JSON.parse(meB.body).session.tenant_id);
    for (const [id, response] of [['a', a], ['b', b]]) {
      for (const workspace of ['a', 'b']) {
        const result = await dispatch(router,'GET','/api/private?workspace_id=workspace-' + workspace,{cookie:cookie(response)});
        assert.equal(result.status, id === workspace ? 200 : 403);
      }
    }
    assert.equal((await dispatch(router,'GET','/api/private?workspace_id=not-owned',{cookie:cookie(a)})).status,403);

    // Login attempts for one address must never throttle unrelated accounts.
    for(let attempt=0;attempt<12;attempt++){
      const denied=await dispatch(router,'POST',path,headers,{email:'target@example.test',password:'invalid'});
      assert.equal(denied.status,401,'target attempt '+attempt);
    }
    assert.equal((await dispatch(router,'POST',path,headers,{email:'target@example.test',password:'invalid'})).status,429);
    assert.equal((await dispatch(router,'POST',path,headers,{email:'unrelated@example.test',password:'invalid'})).status,401);

    delete process.env.STORYENGINE_PUBLIC_ACCOUNT_LOGIN;
    assert.equal((await dispatch(router,'GET','/api/auth/me',{cookie:cookie(a)})).status,401);
    assert.equal((await dispatch(router,'GET','/api/auth/me',{cookie:cookie(b)})).status,401);
  } finally {
    db.close();
    for(const [key,value] of Object.entries(previous)){
      if(value===undefined) delete process.env[key]; else process.env[key]=value;
    }
  }
});
