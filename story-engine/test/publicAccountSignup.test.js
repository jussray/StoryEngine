import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import authSessionRoutes from '../routes/authSession.js';
import {isPublicSignupStart, SIGNUP_PAGE, SIGNUP_START, SIGNUP_CONFIRM, SIGNUP_UNAVAILABLE, SIGNUP_COOKIE} from '../lib/publicAccountSignup.js';
import {createPublicAccountFlowStore} from '../lib/publicAccountFlowStore.js';

const ref='iuxworqsqnyilbxrfctv', origin='https://storyengine.jussco.company';
const enabled={STORYENGINE_PUBLIC_ACCOUNT_SIGNUP:'enabled',STORYENGINE_PUBLIC_ACCOUNT_LOGIN:'enabled',
  STORYENGINE_SUPABASE_PROJECT_REF:ref,SUPABASE_URL:'https://'+ref+'.supabase.co',STORYENGINE_SUPABASE_PUBLISHABLE_KEY:'sb_publishable_fixture'};
const host=Object.freeze({host:'storyengine.jussco.company','x-forwarded-proto':'https'});
const startHeaders=Object.freeze({...host,origin,'sec-fetch-site':'same-origin','content-type':'application/json'});
const input=Object.freeze({email:'creator@example.test',password:'a-long-fixture-secret'});
const code='7f6069a2-6d6a-463c-aa5f-35f75b96bb54';
const providerIdentity=Object.freeze({id:'7a6069a2-6d6a-463c-aa5f-35f75b96bb54',email_confirmed_at:'2026-12-11T00:00:00Z',is_anonymous:false});
const resultCookie=res=>res.headers['set-cookie']?.split(';')[0];

function fixture(t,{env=enabled,startStatus=200,startBody={user:{}},confirmed=true,throwOnStart=false}={}){
  const db = new DatabaseSync(':memory:');
  t.after(()=>db.close());
  const routes=new Map();
  let now=Date.parse('2026-12-11T00:00:00Z'), lastChallenge;
  const calls=[];
  const router={get:(p,h)=>routes.set('GET '+p,h),post:(p,h)=>routes.set('POST '+p,h)};
  const fetchImpl=async (value,opts)=>{
    const url=new URL(value);
    assert.equal(url.origin,'https://'+ref+'.supabase.co');
    assert.equal(opts.redirect,'error');
    assert.equal(opts.headers.apikey,'sb_publishable_fixture');
    assert.ok(opts.signal instanceof AbortSignal);
    calls.push(url.pathname);
    if(url.pathname.endsWith('/signup')){
      assert.equal(opts.method,'POST');
      assert.equal(url.searchParams.get('redirect_to'),origin+SIGNUP_CONFIRM);
      const body=JSON.parse(opts.body);
      assert.ok([input.email,'other@example.test'].includes(body.email));
      assert.equal(body.password,input.password);
      assert.equal(body.code_challenge_method,'s256');
      lastChallenge=body.code_challenge;
      if(throwOnStart)throw Error('fixture upstream failure');
      return Response.json(startBody,{status:startStatus});
    }
    if(url.pathname.endsWith('/token')){
      assert.equal(url.searchParams.get('grant_type'),'pkce');
      const body=JSON.parse(opts.body);
      assert.equal(body.auth_code,code);
      assert.equal(createHash('sha256').update(body.code_verifier).digest('base64url'),lastChallenge);
      return Response.json({access_token:'fixture-provider-access'});
    }
    if(url.pathname.endsWith('/user'))return Response.json(confirmed?providerIdentity:{...providerIdentity,email_confirmed_at:null});
    if(url.pathname.endsWith('/logout'))return new Response(null,{status:204});
    assert.fail('unexpected provider route');
  };
  authSessionRoutes(router,{db,signupOptions:{env,fetchImpl,clock:()=>now}});
  const call=async(method,path,{headers=host,body,url=path}={})=>{
    const out={status:null,headers:{},body:'',setHeader(k,v){this.headers[k.toLowerCase()]=v;},
      writeHead(status,headers={}){this.status=status;for(const [k,v] of Object.entries(headers))this.setHeader(k,v);},
      end(text=''){this.body+=text;}};
    await routes.get(method+' '+path)({method,headers,body,url},out);
    return out;
  };
  const start=(headers=startHeaders,body=input)=>call('POST',SIGNUP_START,{headers,body});
  const confirm=(cookie,url=SIGNUP_CONFIRM+'?code='+code)=>call('GET',SIGNUP_CONFIRM,{
    headers:{...host,cookie,'sec-fetch-mode':'navigate','sec-fetch-dest':'document'},url});
  return {db,calls,call,start,confirm,setTime:delta=>{now+=delta;}};
}

test('signup is off by default, including its usable page and its callback',async t=>{
  const f=fixture(t,{env:{...enabled,STORYENGINE_PUBLIC_ACCOUNT_SIGNUP:undefined}});
  assert.equal((await f.call('GET',SIGNUP_PAGE)).status,404);
  assert.equal((await f.start()).status,404);
  assert.equal((await f.confirm('')).status,404);
  assert.equal(isPublicSignupStart({method:'POST',headers:host},SIGNUP_START,{}),false);
  assert.deepEqual(f.calls,[]);
});

test('flag enabled on the canonical HTTPS host renders signup without hidden identity data',async t=>{
  const f=fixture(t);
  const page=await f.call('GET',SIGNUP_PAGE);
  assert.equal(page.status,200);
  assert.match(page.body,/Send confirmation link/);
  assert.match(page.body,/type="email"/);
  const nonce=page.body.match(/<script nonce="([^"]+)"/)[1];
  assert.ok(page.headers['content-security-policy'].includes("'nonce-"+nonce+"'"));
  assert.equal(page.headers['referrer-policy'],'no-referrer');
  assert.equal(page.body.includes(enabled.STORYENGINE_SUPABASE_PUBLISHABLE_KEY),false);
  assert.equal(isPublicSignupStart({method:'POST',headers:host},SIGNUP_START,enabled),true);
  assert.equal(isPublicSignupStart({method:'GET',headers:host},SIGNUP_START,enabled),false);
  assert.equal(isPublicSignupStart({method:'POST',headers:host},SIGNUP_START+'/extra',enabled),false);
  assert.equal((await f.call('GET',SIGNUP_PAGE,{headers:{...host,'x-forwarded-proto':'http'}})).status,404);
  assert.equal((await f.call('GET',SIGNUP_PAGE,{headers:{...host,host:'other.example.test'}})).status,404);
});

test('signup and confirmation-error links return directly to the real sign-in stage',async t=>{
  const f=fixture(t);
  const page=await f.call('GET',SIGNUP_PAGE);
  const failed=await f.call('GET',SIGNUP_UNAVAILABLE);
  assert.equal(page.status,200);
  assert.match(page.body,/<a href="\/\?view=login">[^<]*StoryEngine sign-in<\/a>/);
  assert.equal(failed.status,400);
  assert.match(failed.body,/<a href="\/\?view=login">return to sign-in<\/a>/);
  assert.match(failed.body,/<a href="\/signup">Start again<\/a>/);
  assert.deepEqual(f.calls,[]);
});

test('signup refuses cross-origin, non-JSON, credentialed, and caller-role bodies before provider use',async t=>{
  const f=fixture(t);
  for(const options of [{origin:'https://other.example.test'},{'sec-fetch-site':'cross-site'},{'content-type':'text/plain'},{authorization:'Bearer fixture'}])
    assert.equal((await f.start({...startHeaders,...options})).status,403);
  assert.equal((await f.start(startHeaders,{...input,role:'founder'})).status,400);
  assert.deepEqual(f.calls,[]);
});

test('valid start and duplicate-shaped rejection give the same public response and flow-cookie contract',async t=>{
  const normal=fixture(t), duplicate=fixture(t,{startStatus:422,startBody:{message:'already registered'}});
  const first=await normal.start(), second=await duplicate.start();
  assert.equal(first.status,202);
  assert.equal(second.status,202);
  assert.equal(first.body,second.body);
  assert.equal(first.body.includes(input.email),false);
  for(const response of [first,second]){
    const cookie=response.headers['set-cookie'];
    assert.match(cookie,new RegExp('^'+SIGNUP_COOKIE+'=[A-Za-z0-9_-]{43}; Max-Age=600; Path=/auth/confirm; Secure; HttpOnly; SameSite=Lax$'));
    assert.equal(cookie.includes('Domain='),false);
    assert.equal(cookie.includes('l99_session'),false);
  }
});

test('signup attempts against one email must not block a different creator',async t=>{
  const f=fixture(t);
  for(let attempt=0;attempt<12;attempt++)assert.equal((await f.start()).status,202,'attempt '+attempt);
  assert.equal((await f.start()).status,429);
  assert.equal((await f.start(startHeaders,{...input,email:'other@example.test'})).status,202);
});

test('misconfigured immediate provider session or transport failure never exposes identity or leaves an open handle',async t=>{
  for(const config of [{startBody:{access_token:'fixture-should-not-escape'}},{throwOnStart:true}]){
    const f=fixture(t,config),response=await f.start();
    assert.equal(response.status,503);
    assert.equal(response.headers['set-cookie'],undefined);
    assert.equal(response.body,'{"error":"signup_unavailable"}');
    assert.equal(f.db.prepare('SELECT count(*) AS n FROM public_account_flows').get().n,0);
  }
});

test('callback validates confirmation only once under concurrent requests and never issues an application session',async t=>{
  const f=fixture(t);
  const cookie=resultCookie(await f.start());
  const all=await Promise.all([f.confirm(cookie),f.confirm(cookie)]);
  assert.deepEqual(all.map(a=>a.headers.location).sort(),['/?view=login',SIGNUP_UNAVAILABLE]);
  assert.ok(all.every(a=>a.status===303 && !a.headers.location.includes(code)));
  const allowed=all.find(a=>a.headers.location==='/?view=login');
  assert.equal(allowed.headers.location,'/?view=login');
  assert.match(allowed.headers['set-cookie'],/Max-Age=0/);
  assert.ok(!allowed.headers['set-cookie'].includes('l99_session'));
  assert.equal(allowed.headers['referrer-policy'],'no-referrer');
  assert.deepEqual(f.calls,['/auth/v1/signup','/auth/v1/token','/auth/v1/user','/auth/v1/logout']);
});

test('expired, duplicate, absent or recovery handles cannot trigger provider exchange',async t=>{
  const f=fixture(t);
  const cookie=resultCookie(await f.start());
  assert.equal((await f.confirm(undefined)).headers.location,SIGNUP_UNAVAILABLE);
  assert.equal((await f.confirm(cookie+'; '+cookie)).headers.location,SIGNUP_UNAVAILABLE);
  assert.equal((await f.confirm(cookie,SIGNUP_CONFIRM+'?code='+code+'&code='+code)).headers.location,SIGNUP_UNAVAILABLE);
  const recovery=createPublicAccountFlowStore(f.db,{clock:()=>Date.parse('2026-12-11T00:00:00Z')});
  const recoveryHandle=recovery.begin('recovery','a'.repeat(44));
  assert.equal((await f.confirm(SIGNUP_COOKIE+'='+recoveryHandle)).headers.location,SIGNUP_UNAVAILABLE);
  f.setTime(600000);
  assert.equal((await f.confirm(cookie)).headers.location,SIGNUP_UNAVAILABLE);
  assert.deepEqual(f.calls,['/auth/v1/signup']);
});

test('unconfirmed identity redirects only to a clean failure page, even if exchange succeeds',async t=>{
  const f=fixture(t,{confirmed:false});
  const response=await f.confirm(resultCookie(await f.start()));
  assert.equal(response.status,303);
  assert.equal(response.headers.location,SIGNUP_UNAVAILABLE);
  assert.equal((await f.call('GET',SIGNUP_UNAVAILABLE)).status,400);
  assert.ok(!response.headers['set-cookie'].includes('l99_session'));
  assert.deepEqual(f.calls,['/auth/v1/signup','/auth/v1/token','/auth/v1/user','/auth/v1/logout']);
});
