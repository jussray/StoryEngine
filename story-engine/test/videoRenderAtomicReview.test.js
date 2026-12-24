import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,writeFileSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ensureVideoEngineSchema} from '../lib/videoEngine.js';
import {ensureOpenVideoRendererSchema, reviewOpenVideoRender, assembleOpenVideoMaster, commitOpenVideoMaster} from '../lib/openVideoRenderer.js';
import {beginRenderAttempt,recordRenderSubmission,observeRender,getRenderAttemptLedger,assertAssemblyReview} from '../lib/videoRenderLedger.js';
import {createContinuityCookie,createProofCookie} from '../lib/videoContinuity.js';

const reviewer={type:'session',principal_type:'human',role:'reviewer',actor_id:'reviewer-fixture',tenant_id:'tenant-fixture'};
function fixture(db=new DatabaseSync(':memory:')){
 db.exec('CREATE TABLE events(id INTEGER PRIMARY KEY,workspace_id TEXT,mode TEXT,event_type TEXT,payload TEXT,duration_ms INTEGER,rollback INTEGER,created_at INTEGER)');
 ensureVideoEngineSchema(db);ensureOpenVideoRendererSchema(db);
 const job={job_id:'job-test',workspace_id:'workspace-test',source_revision_id:'a'.repeat(64),status:'validated',blueprint:{aspect_ratio:'16:9',target_mode:'live_action',visual_style:'cinematic_realism',shots:[{shot_id:'shot-test',duration_seconds:1,provider_prompt:'fixture'}]}};
 db.prepare("INSERT INTO story_video_jobs(job_id,workspace_id,source_revision_id,mode,quality,aspect_ratio,status,blueprint_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)").run(job.job_id,job.workspace_id,job.source_revision_id,'live_action','draft','16:9','validated',JSON.stringify(job.blueprint),1,1);
 const render={render_id:'render-test',job_id:job.job_id,workspace_id:job.workspace_id,shot_id:'shot-test',continuity_cookie:createContinuityCookie(job).value,proof_cookie:`lvz_pc_${'a'.repeat(24)}`,
 status:'complete',renderer:'fixture',output_sha256:'a'.repeat(64),technical_status:'passed',continuity_status:'pending',editorial_status:'pending',media_url:'/api/video-engine/open-renders/render-test/media'};
 const receipt={continuity_cookie:render.continuity_cookie,proof_cookie:render.proof_cookie,output_sha256:render.output_sha256,authority_granted:false};
 db.prepare("INSERT INTO story_video_open_renders(render_id,job_id,workspace_id,shot_id,continuity_cookie,proof_cookie,status,renderer,output_sha256,technical_status,continuity_status,editorial_status,receipt_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(render.render_id,render.job_id,render.workspace_id,render.shot_id,render.continuity_cookie,render.proof_cookie,render.status,render.renderer,render.output_sha256,render.technical_status,render.continuity_status,render.editorial_status,JSON.stringify(receipt),1,1);
 const attempt=beginRenderAttempt(db,{job,shot_id:render.shot_id});
 recordRenderSubmission(db,attempt.attempt_id,render);
 return {db,job,render,attempt};
}
test('review mutation and immutable receipt roll back together when missing exact persisted asset',()=>{
 const {db,render,attempt}=fixture();
 assert.throws(()=>reviewOpenVideoRender(db,render.render_id,{continuity_status:'approved',editorial_status:'approved'},reviewer),{code:'RENDER_ARTIFACT_UNVERIFIED'});
 assert.equal(db.prepare('SELECT continuity_status FROM story_video_open_renders WHERE render_id=?').get(render.render_id).continuity_status,'pending');
 assert.equal(getRenderAttemptLedger(db,attempt.attempt_id).receipt_events.some(e=>e.type==='REVIEW_RECORDED'),false);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM events').get().n,0);
 observeRender(db,render);
 assert.throws(()=>reviewOpenVideoRender(db,render.render_id,{continuity_status:'approved',editorial_status:'approved'},{...reviewer,principal_type:'service'}),{code:'RENDER_HUMAN_REVIEW_REQUIRED'});
 assert.equal(db.prepare('SELECT editorial_status FROM story_video_open_renders WHERE render_id=?').get(render.render_id).editorial_status,'pending');
 const reviewed=reviewOpenVideoRender(db,render.render_id,{continuity_status:'approved',editorial_status:'approved',approver:'caller-fake'},reviewer);
 assert.equal(reviewed.authority_granted,false);
 const ledger=getRenderAttemptLedger(db,attempt.attempt_id);
 assert.equal(ledger.attempt.status,'APPROVED');
 assert.equal(ledger.receipt_events.find(e=>e.type==='REVIEW_RECORDED').payload.reviewer_actor_id,reviewer.actor_id);
 assert.equal(db.prepare('SELECT editorial_status FROM story_video_open_renders WHERE render_id=?').get(render.render_id).editorial_status,'approved');
 db.close();
});
test('mutable approved flags without immutable approval never authorize assembly',()=>{
 const {db,job,render}=fixture();
 observeRender(db,render);
 db.prepare("UPDATE story_video_open_renders SET continuity_status='approved',editorial_status='approved',output_path='nonexistent.mp4' WHERE render_id=?").run(render.render_id);
 assert.throws(()=>assembleOpenVideoMaster(db,job.job_id),{code:'OPEN_RENDER_SHOTS_NOT_APPROVED'});
 db.close();
});

test('approved lineage with changed artifact bytes cannot assemble',()=>{
 const {db,job,render}=fixture();
 observeRender(db,render);
 reviewOpenVideoRender(db,render.render_id,{continuity_status:'approved',editorial_status:'approved'},reviewer);
 const root=mkdtempSync(join(tmpdir(),'review-byte-fixture-'));
 const previous=process.env.LEEVIZE_OPEN_VIDEO_OUTPUT_DIR;
 process.env.LEEVIZE_OPEN_VIDEO_OUTPUT_DIR=root;
 try{
   const path=join(root,'changed.mp4');writeFileSync(path,'synthetic changed bytes');
   db.prepare("UPDATE story_video_open_renders SET output_path=? WHERE render_id=?").run(path,render.render_id);
   assert.throws(()=>assembleOpenVideoMaster(db,job.job_id),{code:'RENDER_ARTIFACT_CONFLICT'});
 }finally{
   if(previous===undefined)delete process.env.LEEVIZE_OPEN_VIDEO_OUTPUT_DIR;else process.env.LEEVIZE_OPEN_VIDEO_OUTPUT_DIR=previous;
   db.close();
 }
});

test('second SQLite connection revokes parent after render, final commit writes no master',()=>{
 const root=mkdtempSync(join(tmpdir(),'review-revocation-fixture-'));
 const file=join(root,'fixture.sqlite');
 const {db,job,render,attempt}=fixture(new DatabaseSync(file));
 const second=new DatabaseSync(file);
 const previous=process.env.LEEVIZE_OPEN_VIDEO_OUTPUT_DIR;
 process.env.LEEVIZE_OPEN_VIDEO_OUTPUT_DIR=root;
 try{
   const parentPath=join(root,'fixture-parent.mp4');writeFileSync(parentPath,'synthetic fixture');
   db.prepare("UPDATE story_video_open_renders SET output_path=? WHERE render_id=?").run(parentPath,render.render_id);
   observeRender(db,render);
   reviewOpenVideoRender(db,render.render_id,{continuity_status:'approved',editorial_status:'approved'},reviewer);
   const lineage=assertAssemblyReview(db,render);
   const entries=[{row:render,shot_id:render.shot_id,lineage,copied_sha256:lineage.output_sha256}];
   const masterPath=join(root,'untrusted-fixture-master.mp4');writeFileSync(masterPath,'synthetic untrusted output');
   const receipt={job_id:job.job_id,workspace_id:job.workspace_id,continuity_cookie:render.continuity_cookie,shot_id:'__master__',
     render_id:'master-test',output_sha256:'b'.repeat(64),proof_cookie:`lvz_pc_${'b'.repeat(24)}`,created_at:Date.now(),parent_renders:[lineage],authority_granted:false,release_ready:false};
   // Second connection models an actual human revocation while FFmpeg is outside the transaction.
   reviewOpenVideoRender(second,render.render_id,{editorial_status:'rejected'},reviewer);
   assert.throws(()=>commitOpenVideoMaster(db,job,entries,receipt,masterPath),{code:'RENDER_LINEAGE_MISMATCH'});
   assert.equal(db.prepare("SELECT COUNT(*) n FROM story_video_open_renders WHERE render_id='master-test'").get().n,0);
   assert.equal(db.prepare("SELECT COUNT(*) n FROM story_video_render_attempts WHERE render_id='master-test'").get().n,0);
   assert.equal(getRenderAttemptLedger(db,attempt.attempt_id).attempt.status,'REVIEWED');
   assert.equal(existsSync(masterPath),true); // preserve untrusted output, not registered or served
   reviewOpenVideoRender(second,render.render_id,{editorial_status:'approved'},reviewer);
   second.prepare('UPDATE story_video_jobs SET source_revision_id=? WHERE job_id=?').run('f'.repeat(64),job.job_id);
   assert.throws(()=>commitOpenVideoMaster(db,job,entries,receipt,masterPath),{code:'RENDER_LINEAGE_MISMATCH'});
   assert.equal(db.prepare("SELECT COUNT(*) n FROM story_video_open_renders WHERE render_id='master-test'").get().n,0);
 }finally{
   if(previous===undefined)delete process.env.LEEVIZE_OPEN_VIDEO_OUTPUT_DIR;else process.env.LEEVIZE_OPEN_VIDEO_OUTPUT_DIR=previous;
   second.close();db.close();
 }
});


function preparedMasterFixture(root) {
 const {db,job,render,attempt}=fixture();
 const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
 const parentBytes=Buffer.from('synthetic parent artifact bytes');
 const parentPath=join(root,'parent-fixture.mp4');
 writeFileSync(parentPath,parentBytes);
 render.output_sha256=sha(parentBytes);
 render.proof_cookie=createProofCookie(job,{evidence_class:'test_fixture',output_sha256:render.output_sha256}).value;
 const parentReceipt={continuity_cookie:render.continuity_cookie,proof_cookie:render.proof_cookie,output_sha256:render.output_sha256,authority_granted:false};
 db.prepare('UPDATE story_video_open_renders SET output_path=?,output_sha256=?,proof_cookie=?,receipt_json=? WHERE render_id=?')
   .run(parentPath,render.output_sha256,render.proof_cookie,JSON.stringify(parentReceipt),render.render_id);
 observeRender(db,render);
 reviewOpenVideoRender(db,render.render_id,{continuity_status:'approved',editorial_status:'approved'},reviewer);
 const lineage=assertAssemblyReview(db,render);
 const entries=[{row:render,shot_id:render.shot_id,lineage,copied_sha256:sha(parentBytes)}];
 const masterPath=join(root,'master-fixture.mp4');
 const masterBytes=Buffer.from('synthetic master artifact bytes');
 writeFileSync(masterPath,masterBytes);
 const outputSha=sha(masterBytes);
 const receipt={job_id:job.job_id,workspace_id:job.workspace_id,continuity_cookie:render.continuity_cookie,shot_id:'__master__',
   render_id:'master-commit-fixture',output_sha256:outputSha,proof_cookie:createProofCookie(job,{evidence_class:'test_fixture',output_sha256:outputSha}).value,
   created_at:Date.now(),parent_renders:[lineage],zero_cost:{attested:false,billing_verified:false},authority_granted:false,release_ready:false};
 return {db,job,render,attempt,entries,receipt,masterPath,lineage};
}

test('final commit atomically persists master, cost, log and immutable parent lineage',()=>{
 const root=mkdtempSync(join(tmpdir(),'master-commit-fixture-'));
 const previous=process.env.LEEVIZE_OPEN_VIDEO_OUTPUT_DIR;
 process.env.LEEVIZE_OPEN_VIDEO_OUTPUT_DIR=root;
 const f=preparedMasterFixture(root);
 try {
   const result=commitOpenVideoMaster(f.db,f.job,f.entries,f.receipt,f.masterPath);
   assert.equal(result.render_id,f.receipt.render_id);
   assert.equal(result.output_sha256,f.receipt.output_sha256);
   assert.equal(result.authority_granted,false);
   assert.equal(result.receipt.release_ready,false);
   assert.equal(result.ledger.attempt.status,'ASSEMBLED');
   assert.equal(result.ledger.receipt_chain.valid,true);
   const event=result.ledger.receipt_events.find(e=>e.type==='ASSEMBLY_COMPLETED');
   assert.deepEqual(event.payload.parent_renders,[f.lineage]);
   assert.equal(event.authority_granted,false);
   const stored=f.db.prepare('SELECT * FROM story_video_open_renders WHERE render_id=?').get(f.receipt.render_id);
   assert.equal(stored.output_sha256,f.receipt.output_sha256);
   assert.deepEqual(JSON.parse(stored.receipt_json).parent_renders,[f.lineage]);
   assert.equal(f.db.prepare('SELECT COUNT(*) n FROM story_video_cost_ledger WHERE render_id=?').get(f.receipt.render_id).n,1);
   assert.equal(f.db.prepare("SELECT COUNT(*) n FROM events WHERE event_type='video.open_master.completed'").get().n,1);
 } finally {
   if(previous===undefined)delete process.env.LEEVIZE_OPEN_VIDEO_OUTPUT_DIR;else process.env.LEEVIZE_OPEN_VIDEO_OUTPUT_DIR=previous;
   f.db.close();
 }
});

test('induced assembly ledger write failure rolls back every master record and preserves parent proof',()=>{
 const root=mkdtempSync(join(tmpdir(),'master-ledger-failure-fixture-'));
 const previous=process.env.LEEVIZE_OPEN_VIDEO_OUTPUT_DIR;
 process.env.LEEVIZE_OPEN_VIDEO_OUTPUT_DIR=root;
 const f=preparedMasterFixture(root);
 try {
   const parentBefore=getRenderAttemptLedger(f.db,f.attempt.attempt_id);
   f.db.exec(`CREATE TRIGGER fixture_fail_assembly_ledger BEFORE INSERT ON story_video_render_receipt_events
     WHEN NEW.event_type='ASSEMBLY_COMPLETED' BEGIN SELECT RAISE(ABORT,'fixture assembly ledger failure'); END;`);
   assert.throws(()=>commitOpenVideoMaster(f.db,f.job,f.entries,f.receipt,f.masterPath),/fixture assembly ledger failure/);
   for(const table of ['story_video_open_renders','story_video_render_attempts','story_video_render_receipt_events','story_video_cost_ledger']){
     assert.equal(f.db.prepare(`SELECT COUNT(*) n FROM ${table} WHERE render_id=?`).get(f.receipt.render_id).n,0,table);
   }
   assert.equal(f.db.prepare("SELECT COUNT(*) n FROM events WHERE event_type='video.open_master.completed'").get().n,0);
   const parentAfter=getRenderAttemptLedger(f.db,f.attempt.attempt_id);
   assert.deepEqual(parentAfter.receipt_events,parentBefore.receipt_events);
   assert.equal(parentAfter.attempt.status,'APPROVED');
   assert.equal(parentAfter.receipt_chain.valid,true);
   assert.equal(existsSync(f.masterPath),true); // unregistered fixture is preserved
 } finally {
   if(previous===undefined)delete process.env.LEEVIZE_OPEN_VIDEO_OUTPUT_DIR;else process.env.LEEVIZE_OPEN_VIDEO_OUTPUT_DIR=previous;
   f.db.close();
 }
});
