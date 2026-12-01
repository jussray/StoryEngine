import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import outlineRoutes from '../routes/outline.js';
import * as Outline from '../models/outlineModel.js';

function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../db/schema.sql', import.meta.url), 'utf8'));
  Outline.upsert(db,'workspace-outline','Original outline');
  let save;
  outlineRoutes({get(){},put(path,handler){if(path==='/api/outline/:workspace_id')save=handler;}},db);
  const invoke = (body, workspace='workspace-outline') => {
    const res={writeHead(status){this.status=status;},end(body){this.body=JSON.parse(body);}};
    save({params:{workspace_id:workspace},body,auth:{role:'creator',workspace_ids:['workspace-outline']}},res);
    return res;
  };
  return {db,invoke};
}
test('outline update and audit event commit together',()=>{
  const {db,invoke}=fixture();
  try {
    assert.equal(invoke({content:'Revised outline'}).status,200);
    assert.equal(Outline.get(db,'workspace-outline').content,'Revised outline');
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM events WHERE workspace_id=? AND event_type='outline_updated'").get('workspace-outline').n,1);
  } finally {db.close();}
});
test('invalid or missing content preserves outline and audit history',()=>{
  const {db,invoke}=fixture();
  try {
    for(const body of [{},{content:null},{content:{invalid:true}}]) assert.equal(invoke(body).status,400);
    assert.equal(Outline.get(db,'workspace-outline').content,'Original outline');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM events').get().n,0);
    assert.equal(invoke({content:'foreign'},'other-workspace').status,403);
    assert.equal(Outline.get(db,'other-workspace'),undefined);
  } finally {db.close();}
});
test('event failure rolls back outline update',()=>{
  const {db,invoke}=fixture();
  try {
    db.exec("CREATE TRIGGER reject_outline_event BEFORE INSERT ON events WHEN NEW.event_type='outline_updated' BEGIN SELECT RAISE(ABORT, 'injected outline event failure'); END");
    assert.throws(()=>invoke({content:'Changed'}),/injected outline event failure/);
    assert.equal(Outline.get(db,'workspace-outline').content,'Original outline');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM events').get().n,0);
    assert.equal(db.isTransaction,false);
  } finally {db.close();}
});
