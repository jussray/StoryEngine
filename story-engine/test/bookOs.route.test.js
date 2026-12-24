import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import bookOsRoutes from '../routes/bookOs.js';
import { bookOsIdempotencyKey } from '../lib/bookOsService.js';

const cap = 'book-idea-generator';
const input = { seed: 'synthetic story idea', count: 3 };
const body = { capability_id: cap, input, idempotency_key: 'one' };
const authA = { tenant_id: 'ta', actor_id: 'alice', role: 'creator', workspace_ids: ['a'] };
const authB = { tenant_id: 'tb', actor_id: 'bob', role: 'creator', workspace_ids: ['b'] };
function fixture(completeJson) {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE stories(workspace_id TEXT PRIMARY KEY, tenant_id TEXT);
    CREATE TABLE workspace_memberships(workspace_id TEXT, tenant_id TEXT, actor_id TEXT);
    CREATE TABLE events(workspace_id TEXT, mode TEXT, event_type TEXT, payload TEXT, duration_ms INTEGER, rollback INTEGER, created_at INTEGER);
    INSERT INTO stories VALUES ('a','ta'),('b','tb'),('legacy-unbound',NULL);`);
  const routes = new Map();
  bookOsRoutes({ get(path, handler) { routes.set('GET '+path,handler); }, post(path, handler) { routes.set('POST '+path,handler); } },db,{modelCompleteJson:completeJson});
  async function run(workspace_id, auth, requestBody=body) {
    const res = { writeHead(status, headers) { this.status=status; this.headers=headers; }, end(value) { this.body=JSON.parse(value); this.writableEnded=true; } };
    await routes.get('POST /api/book-os/:workspace_id/run')({db,params:{workspace_id},auth,body:requestBody},res);
    return res;
  }
  return {db,run};
}

test('concurrent actual route requests claim once, persist once and retry the exact completed receipt', async () => {
  let calls=0;
  const f=fixture(async (prompt, options)=> {
    calls++; assert.equal(options.maxRetries,0); await new Promise(resolve=>setTimeout(resolve,25));
    return {ideas:[{rank:1}]};
  });
  try {
    const results=await Promise.all([f.run('a',authA),f.run('a',authA)]);
    assert.equal(calls,1); assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
    assert.equal(results.find(r=>r.status===409).body.code,'BOOK_OS_PENDING');
    const first=results.find(r=>r.status===200).body;
    const retry=await f.run('a',authA);
    assert.equal(retry.status,200); assert.equal(retry.body.deduplicated,true);
    assert.equal(retry.body.run_id,first.run_id); assert.equal(calls,1);
    assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM book_os_runs').get().count,1);
    const distinct=await f.run('b',authB);
    assert.equal(distinct.status,200); assert.notEqual(distinct.body.run_id,first.run_id);
    assert.notEqual(distinct.body.idempotency_key,first.idempotency_key); assert.equal(calls,2);
  } finally { f.db.close(); }
});

test('unknown, cross-tenant and unbound workspaces never invoke the model', async () => {
  let calls=0; const f=fixture(async()=>{calls++;return {ideas:[]};});
  try {
    for(const [workspace,auth] of [['a',null],['a',authB],['missing',{...authA,role:'administrator',workspace_ids:['*']}],['legacy-unbound',{...authA,role:'administrator',workspace_ids:['*']}]]) {
      assert.equal((await f.run(workspace,auth)).status,403);
    }
    assert.equal(calls,0); assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM book_os_runs').get().count,0);
  } finally { f.db.close(); }
});

test('ambiguous provider failure leaves pending receipt and never retries', async () => {
  let calls=0; const f=fixture(async()=>{calls++;throw new Error('synthetic ambiguous provider failure');});
  try {
    assert.equal((await f.run('a',authA)).status,500);
    const second=await f.run('a',authA);
    assert.equal(second.status,409); assert.equal(second.body.code,'BOOK_OS_PENDING'); assert.equal(calls,1);
    assert.deepEqual(JSON.parse(f.db.prepare('SELECT receipt_json FROM book_os_runs').get().receipt_json),{status:'pending'});
  } finally { f.db.close(); }
});

test('legacy receipt without tenant binding is preserved and neither leaked nor replayed', async () => {
  let calls=0; const f=fixture(async()=>{calls++;return {ideas:[{rank:1}]};});
  try {
    const oldKey=bookOsIdempotencyKey(cap,input,body.idempotency_key);
    const old=JSON.stringify({run_id:'legacy',output:{ideas:['private synthetic prior receipt']}});
    f.db.prepare('INSERT INTO book_os_runs VALUES (?,?,?,?,?)').run(oldKey,'a',cap,old,0);
    const prior=await f.run('a',authA);
    assert.equal(prior.status,409); assert.equal(prior.body.code,'BOOK_OS_PENDING');
    assert.ok(!JSON.stringify(prior.body).includes('private synthetic prior receipt')); assert.equal(calls,0);
    const other=await f.run('b',authB); assert.equal(other.status,200); assert.equal(calls,1);
    assert.equal(f.db.prepare('SELECT receipt_json FROM book_os_runs WHERE idempotency_key=?').get(oldKey).receipt_json,old);
  } finally { f.db.close(); }
});

test('invalid model output remains unresolved rather than spending again', async () => {
  let calls=0; const f=fixture(async()=>{calls++;return {wrong:true};});
  try {
    assert.equal((await f.run('a',authA)).status,502);
    assert.equal((await f.run('a',authA)).status,409);
    assert.equal(calls,1);
    assert.deepEqual(JSON.parse(f.db.prepare('SELECT receipt_json FROM book_os_runs').get().receipt_json),{status:'pending'});
  } finally { f.db.close(); }
});
