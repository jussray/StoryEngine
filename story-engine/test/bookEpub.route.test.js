import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import artifactRoutes from '../routes/artifacts.js';

test('EPUB GET and POST require authenticated workspace access and do not mutate chapters', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec("CREATE TABLE stories(workspace_id TEXT, tenant_id TEXT, title TEXT); CREATE TABLE workspace_memberships(workspace_id TEXT, tenant_id TEXT, actor_id TEXT); CREATE TABLE chapters(id INTEGER, workspace_id TEXT, position INTEGER, title TEXT, content TEXT); INSERT INTO stories VALUES ('a','ta','A'),('b','tb','B'); INSERT INTO workspace_memberships VALUES ('a','ta','alice'),('b','tb','bob'); INSERT INTO chapters VALUES (1,'a',0,'A','Synthetic manuscript A'),(2,'b',0,'B','Synthetic manuscript B');");
    const routes = new Map();
    artifactRoutes({ get(path, h) { routes.set('GET '+path,h); }, post(path, h) { routes.set('POST '+path,h); } }, db);
    function request(method, workspace_id, auth, body = {author:'Example',language:'en'}) {
      const res = { writeHead(status, headers) { this.status=status; this.headers=headers; }, end(body) { this.body=body; this.writableEnded=true; } };
      routes.get(method+' /api/workspaces/:workspace_id/exports/epub')({db,params:{workspace_id},auth,body},res);
      return res;
    }
    const auth = {tenant_id:'ta',actor_id:'alice',role:'creator',workspace_ids:['*']};
    for (const method of ['GET','POST']) {
      assert.equal(request(method,'a',null).status,401);
      assert.equal(request(method,'b',auth).status,403);
      assert.equal(request(method,'a',{...auth,workspace_ids:['b']}).status,403);
      const r = request(method,'a',auth);
      assert.equal(r.status,200);
      assert.equal(r.headers['Content-Type'],'application/epub+zip');
      assert.equal(r.headers['Cache-Control'],'private, no-store');
      assert.ok(r.body.includes(Buffer.from('Synthetic manuscript A')));
      assert.ok(!r.body.includes(Buffer.from('Synthetic manuscript B')));
    }
    assert.equal(request('POST','a',auth,{}).status,422);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM chapters').get().count,2);
  } finally { db.close(); }
});
