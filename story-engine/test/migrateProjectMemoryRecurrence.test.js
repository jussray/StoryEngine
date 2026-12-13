import assert from 'node:assert/strict';
import test from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {migrateProjectMemoryRecurrence as migrate} from '../db/migrateProjectMemoryRecurrence.js';
const schema=readFileSync(new URL('../db/schema.sql',import.meta.url),'utf8');
const legacy= schema.replace(/(CREATE TABLE IF NOT EXISTS project_memory_versions \([\s\S]*?UNIQUE\(workspace_id, version\))(?=\s*\);)/, '$1,\n  UNIQUE(workspace_id, memory_hash)');
const sql='INSERT INTO project_memory_versions (workspace_id,version,memory_hash,snapshot_json,reason,created_at) VALUES (?,?,?,?,?,?)';
for (const type of ['canonical','lazy']) {
 test(type+' precursor preserves rows, identity and recurrence', () => {
  const db=new DatabaseSync(':memory:');
  try {
   if(type==='canonical') db.exec(legacy);
   else { const m=legacy.match(/CREATE TABLE IF NOT EXISTS project_memory_versions \([\s\S]*?\n\);/); assert.ok(m); db.exec(m[0].replace(" DEFAULT (unixepoch('now') * 1000)",'')); }
   db.prepare(sql).run('workspace-a',1,'A','{"text":"A"}','first',1);
   db.prepare(sql).run('workspace-a',2,'B','{"text":"B"}','second',2);
   db.prepare(sql).run('workspace-b',1,'A','{"text":"a different workspace"}','first',3);
   db.prepare(sql).run('workspace-a',4,'discarded','{}','fixture',4);
   db.exec('DELETE FROM project_memory_versions WHERE version=4');
   const before=db.prepare('SELECT * FROM project_memory_versions ORDER BY id').all();
   assert.throws(()=>db.prepare(sql).run('workspace-a',3,'A','{}','recurrence',5),/UNIQUE/);
   assert.equal(migrate(db),true);
   assert.deepEqual(db.prepare('SELECT * FROM project_memory_versions ORDER BY id').all(),before);
   const c=db.prepare(sql).run('workspace-a',3,'A','{}','recurrence',5);
   assert.equal(Number(c.lastInsertRowid),5);
   assert.throws(()=>db.prepare(sql).run('workspace-a',3,'different','{}','collision',6),/UNIQUE/);
   assert.equal(migrate(db),false);
  } finally { db.close(); }
 });
}
test('fresh schema is an idempotent no-op',()=>{const db=new DatabaseSync(':memory:');try{db.exec(schema);assert.equal(migrate(db),false);}finally{db.close();}});
test('unexpected dependencies fail closed and preserve every row',()=>{const db=new DatabaseSync(':memory:');try{
 db.exec(legacy);db.prepare(sql).run('workspace-a',1,'A','{}','first',1);
 db.exec('CREATE VIEW snapshot_refs AS SELECT id FROM project_memory_versions');
 assert.throws(()=>migrate(db),/Unexpected project memory schema dependency/);
 assert.equal(db.prepare('SELECT count(*) n FROM project_memory_versions').get().n,1);
 assert.equal(db.isTransaction,false);
}finally{db.close();}});
