import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../public/l99_auth.js', import.meta.url), 'utf8');

function browserHarness() {
  const calls = [];
  const removed = [];
  let prompts = 0;
  const session = { authenticated: true, session: { role: 'creator' } };
  const window = {
    location: { origin: 'https://storyengine.jussco.company' },
    sessionStorage: { removeItem(key) { removed.push(key); } },
    localStorage: { removeItem(key) { removed.push(key); } },
    prompt() { prompts++; throw new Error('Native prompt must not appear'); },
    async fetch(url, init = {}) {
      calls.push({ url, init });
      if (url === '/api/auth/me') return { ok: false, status: 401, json: async () => ({ error: 'unauthorized' }) };
      if (url === '/api/auth/session') return { ok: true, status: 201, json: async () => session };
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    }
  };
  const document = { querySelector: selector => selector === 'meta[name="storyengine-manual-auth"]' ? {} : null };
  runInNewContext(source, { window, document });
  return { window, calls, removed, get prompts() { return prompts; } };
}

test('public first load never asks for a bootstrap key or performs an auth handshake', () => {
  const browser = browserHarness();
  assert.equal(browser.prompts, 0);
  assert.equal(browser.calls.length, 0);
  assert.deepEqual(browser.removed, ['l99_api_key', 'l99_api_key']);
});

test('anonymous creator API request requires explicit sign-in without showing a native prompt', async () => {
  const browser = browserHarness();
  await assert.rejects(browser.window.fetch('/api/stories'), error =>
    error.code === 'AUTH_REQUIRED' && /sign in/i.test(error.message)
  );
  assert.equal(browser.prompts, 0);
  assert.deepEqual(browser.calls.map(call => call.url), ['/api/auth/me']);
});

test('explicit sign-in exchanges a key for a cookie session and resumes API access', async () => {
  const browser = browserHarness();
  const session = await browser.window.L99Auth.signInWithKey('example-private-key');
  assert.equal(session.authenticated, true);
  await browser.window.fetch('/api/stories');
  assert.deepEqual(browser.calls.map(call => call.url), ['/api/auth/session', '/api/stories']);
  assert.equal(browser.calls[0].init.headers['x-api-key'], 'example-private-key');
  assert.equal(browser.calls[1].init.credentials, 'same-origin');
  assert.equal(browser.calls[1].init.headers?.['x-api-key'], undefined);
  assert.equal(browser.prompts, 0);
});

test('missing key is rejected without a server request', async () => {
  const browser = browserHarness();
  await assert.rejects(browser.window.L99Auth.signInWithKey('   '), /access key/i);
  assert.equal(browser.calls.length, 0);
});

test('email code client rejects disabled, false, missing, stale or wrong session receipts', async () => {
  const oldId='session_123e4567-e89b-42d3-a456-426614174001';
  const newId='session_123e4567-e89b-42d3-a456-426614174002';
  const snapshot=(id,overrides={})=>({authenticated:true,session:{role:'creator',auth_type:'session',principal_type:'human',session_id:id,...overrides}});
  const harness=({enabled=true,prior=null,receipt={authenticated:true,session_id:newId},readback=snapshot(newId)}={})=>{
    const calls=[]; let reads=0;
    const window={location:{origin:'https://storyengine.jussco.company'},sessionStorage:{removeItem(){}},localStorage:{removeItem(){}},
      async fetch(url,init={}){calls.push({url,init});
        if(url.endsWith('/request-code'))return {status:202,json:async()=>({accepted:true})};
        if(url.endsWith('/verify-code'))return {status:201,json:async()=>receipt};
        if(url==='/api/auth/me'){
          const current=reads++===0?prior:readback;
          return current?{status:200,ok:true,json:async()=>current}:{status:401,ok:false,json:async()=>({error:'unauthorized'})};
        }
        throw Error('unexpected mock request');
      }};
    const document={querySelector:s=>s==='meta[name="storyengine-manual-auth"]'||(enabled&&s.includes('storyengine-public-account-login'))?{}:null};
    runInNewContext(source,{window,document});
    return {auth:window.L99Auth,calls};
  };
  const disabled=harness({enabled:false});
  await assert.rejects(disabled.auth.requestEmailCode('creator@example.test'),/not available/);
  await assert.rejects(disabled.auth.signInWithEmailCode('creator@example.test','123456'),/not available/);
  assert.equal(disabled.calls.length,0);
  const valid=harness({prior:snapshot(oldId)});
  await valid.auth.requestEmailCode('creator@example.test');
  assert.deepEqual(valid.calls.map(c=>c.url),['/api/auth/public-account/request-code']);
  assert.deepEqual(JSON.parse(valid.calls[0].init.body),{email:'creator@example.test'});
  const result=await valid.auth.signInWithEmailCode('creator@example.test','123456');
  assert.equal(result.session.role,'creator');assert.equal(result.session.session_id,newId);
  assert.deepEqual(valid.calls.map(c=>c.url),['/api/auth/public-account/request-code','/api/auth/me','/api/auth/public-account/verify-code','/api/auth/me']);
  assert.deepEqual(JSON.parse(valid.calls[2].init.body),{email:'creator@example.test',code:'123456'});
  assert.equal(valid.calls[2].init.headers['x-api-key'],undefined);
  assert.equal(valid.calls[0].init.redirect,'error');assert.equal(valid.calls[2].init.redirect,'error');
  for(const options of [
    {prior:snapshot(oldId),receipt:{authenticated:false,session_id:newId},readback:snapshot(oldId)},
    {prior:snapshot(oldId),receipt:{authenticated:true},readback:snapshot(oldId)},
    {prior:snapshot(oldId),receipt:{authenticated:true,session_id:'invalid'},readback:snapshot(oldId)},
    {prior:snapshot(oldId),receipt:{authenticated:true,session_id:oldId},readback:snapshot(oldId)},
    {prior:snapshot(oldId),receipt:{authenticated:true,session_id:newId},readback:snapshot(oldId)},
    {readback:snapshot(newId,{role:'administrator'})},
    {readback:snapshot(newId,{auth_type:'scoped_api_key'})},
    {readback:snapshot(newId,{principal_type:'unknown'})},
    {readback:snapshot(newId,{session_id:null})},
    {readback:{authenticated:false,session:{role:'creator',auth_type:'session',principal_type:'human',session_id:newId}}}
  ]){
    const invalid=harness(options);
    await assert.rejects(invalid.auth.signInWithEmailCode('creator@example.test','123456'),/could not be verified/,JSON.stringify(options));
  }
});

test('201 with authenticated false cannot be rescued by an old creator cookie', async()=>{
  const oldId='session_123e4567-e89b-42d3-a456-426614174001';
  const calls=[];
  const window={location:{origin:'https://storyengine.jussco.company'},sessionStorage:{removeItem(){}},localStorage:{removeItem(){}},
    async fetch(url){calls.push(url);if(url.endsWith('/verify-code'))return {status:201,json:async()=>({authenticated:false})};
      return {status:200,ok:true,json:async()=>({authenticated:true,session:{role:'creator',auth_type:'session',principal_type:'human',session_id:oldId}})};}};
  const document={querySelector:()=>({})};runInNewContext(source,{window,document});
  await assert.rejects(window.L99Auth.signInWithEmailCode('creator@example.test','123456'),/could not be verified/);
  assert.deepEqual(calls,['/api/auth/me','/api/auth/public-account/verify-code']);
});
