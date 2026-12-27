import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { Readable } from 'node:stream';
import { createRouter } from '../lib/miniRouter.js';
import videoEngineRoutes from '../routes/videoEngine.js';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { createStoryVideoJob } from '../lib/videoEngine.js';
import {
  __testing as T,
  deleteStoryVideoExport,
  ensureVideoExportSchema,
  getStoryVideoExportFile,
  renderStoryVideoReviewCopy,
  getStoryVideoReviewCopyFile,
  pruneOldExports,
  renderStoryVideoExport
} from '../lib/videoExport.js';

const schema = readFileSync(new URL('../db/schema.sql', import.meta.url), 'utf8');

function fixtureDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(schema);
  db.prepare(`INSERT INTO stories (workspace_id, title, genre, pitch) VALUES (?, ?, ?, ?)`)
    .run('workspace_video_export', 'The Lantern Door', 'fantasy', 'A child finds a door that only appears during storms.');
  db.prepare(`INSERT INTO chapters (workspace_id, chapter_id, title, content, position) VALUES (?, ?, ?, ?, ?)`)
    .run('workspace_video_export', 'chapter_1', 'The Storm', 'Rain hammered the windows. Mina saw a violet door glowing across the street.', 0);
  db.prepare(`INSERT INTO memory_characters (workspace_id, char_id, name, role, traits, data_json) VALUES (?, ?, ?, ?, ?, ?)`)
    .run('workspace_video_export', 'mina', 'Mina', 'protagonist', JSON.stringify(['brave', 'curious']), JSON.stringify({ locked_visuals: ['yellow raincoat', 'silver glasses'] }));
  return db;
}

test('validated zero-provider job exports one deterministic 30-second MP4, verifies it with ffprobe, and reuses its receipt', async () => {
  const db = fixtureDb();
  const outputDir = mkdtempSync(join(tmpdir(), 'l99-video-test-'));
  const previousOutput = process.env.L99_VIDEO_OUTPUT_DIR;
  process.env.L99_VIDEO_OUTPUT_DIR = outputDir;
  try {
    const job = createStoryVideoJob(db, {
      workspace_id: 'workspace_video_export',
      mode: 'cinematic_3d',
      visual_style: 'cinematic_realism',
      quality: 'draft',
      aspect_ratio: '16:9'
    });
    db.prepare(`UPDATE story_video_jobs SET status='validated' WHERE job_id=?`).run(job.job_id);

    const first = await renderStoryVideoExport(db, job.job_id);
    assert.equal(first.status, 'complete');
    assert.equal(first.scene_count, 6);
    assert.equal(first.duration_seconds, 30);
    assert.equal(first.actual_cost_usd, 0);
    assert.equal(first.receipt.schema_version, '1.2.0');
    assert.equal(first.receipt.renderer, 'ffmpeg_ffprobe_ken_burns_espeak_v3');
    assert.equal(first.receipt.provider_generation, false);
    assert.equal(first.receipt.provider_cost_usd, 0);
    assert.equal(first.receipt.motion, 'ken_burns_zoompan');
    assert.equal(first.receipt.captions.embedded, true);
    assert.ok(['tts_unavailable','tts_synthesized','tts_partial','tts_empty_narration'].includes(first.receipt.voiceover.status));
    assert.equal(first.receipt.chapters.count, 6);
    assert.equal(first.receipt.media_probe.chapters, 6);
    assert.equal(first.receipt.media_probe.verifier, 'ffprobe');
    assert.equal(first.receipt.media_probe.verified, true);
    assert.deepEqual(first.receipt.media_probe.dimensions, { width: 640, height: 360 });
    assert.ok(first.receipt.media_probe.streams.some(stream => stream.codec_type === 'video'));
    assert.ok(first.receipt.media_probe.streams.some(stream => stream.codec_type === 'audio'));
    assert.ok(first.receipt.media_probe.streams.some(stream => stream.codec_type === 'subtitle'));
    assert.equal(first.reused, false);
    assert.ok(first.byte_size > 1000);
    assert.match(first.content_hash, /^[0-9a-f]{64}$/);

    const file = getStoryVideoExportFile(db, first.export_id);
    assert.ok(file);
    const bytes = readFileSync(file.path);
    assert.ok(bytes.subarray(4, 12).toString('ascii').includes('ftyp'));

    const second = await renderStoryVideoExport(db, job.job_id);
    assert.equal(second.export_id, first.export_id);
    assert.equal(second.content_hash, first.content_hash);
    assert.equal(second.reused, true);

    const exportEvents = db.prepare(`SELECT event_type,payload FROM events WHERE workspace_id=? AND event_type='video.export.completed'`).all('workspace_video_export');
    assert.equal(exportEvents.length, 1);
    const eventPayload = JSON.parse(exportEvents[0].payload);
    assert.equal(eventPayload.provider_cost_usd, 0);
    assert.equal(eventPayload.media_verified, true);

    writeFileSync(file.path, bytes.subarray(0, 16));
    assert.equal(getStoryVideoExportFile(db, first.export_id), null);
    const repaired = await renderStoryVideoExport(db, job.job_id);
    assert.equal(repaired.reused, false);
    assert.equal(repaired.export_id, first.export_id);
    assert.equal(readFileSync(getStoryVideoExportFile(db, first.export_id).path).length, repaired.byte_size);
  } finally {
    if (previousOutput === undefined) delete process.env.L99_VIDEO_OUTPUT_DIR;
    else process.env.L99_VIDEO_OUTPUT_DIR = previousOutput;
    db.close();
    rmSync(outputDir, { recursive: true, force: true });
  }
});

test('export refuses unvalidated or non-zero-provider-cost jobs', async () => {
  const db = fixtureDb();
  try {
    const job = createStoryVideoJob(db, { workspace_id: 'workspace_video_export' });
    await assert.rejects(() => renderStoryVideoExport(db, job.job_id), /must pass Playwright validation/);
    db.prepare(`UPDATE story_video_jobs SET status='validated',estimated_cost_usd=0.25 WHERE job_id=?`).run(job.job_id);
    await assert.rejects(() => renderStoryVideoExport(db, job.job_id), /non-zero provider cost/);
  } finally {
    db.close();
  }
});

test('unit helpers: clamp, timestamps, captions, chapters, speed, colors', () => {
  assert.equal(T.clampInt('50', 1, 10, 7), 10);
  assert.equal(T.clampInt('x', 1, 10, 7), 7);
  assert.equal(T.srtTimestamp(3661.25), '01:01:01,250');
  const srt = T.captionsFor([
    { duration_seconds: 5, narration: 'Hello world.' },
    { duration_seconds: 5, narration: 'Arrow --> here.' }
  ]);
  assert.match(srt, /Arrow → here\./);
  const chapters = T.buildChaptersFile([{ duration_seconds: 5 }, { duration_seconds: 5 }]);
  assert.match(chapters, /^;FFMETADATA1/);
  assert.equal((chapters.match(/\[CHAPTER\]/g) || []).length, 2);
  assert.match(chapters, /START=5000\nEND=10000\ntitle=Scene 2/);
  assert.equal(T.estimateEspeakSpeed('', 5), 155);
  assert.ok(T.estimateEspeakSpeed('a b c d e f g h i j', 1) <= 400);
  assert.deepEqual(T.parseHexColor('#ff0088', '#000000'), [255, 0, 136]);
  assert.deepEqual(T.parseHexColor('bad', '#aabbcc'), [170, 187, 204]);
});

test('unit helpers: deterministic frames, scenes, fingerprint', () => {
  const bp = { preview_theme: { bg: '#09080d', accent: '#a77cff', panel: '#15121d' }, character_bible: [] };
  const scene = { scene_index: 1, source_shot_id: 's1', characters: [], emotion: 'story', intensity: 'medium' };
  const a = T.deterministicFramePpm(bp, scene, 32, 18);
  assert.equal(a.toString('hex'), T.deterministicFramePpm(bp, scene, 32, 18).toString('hex'));
  assert.equal(a.length, 'P6\n32 18\n255\n'.length + 32 * 18 * 3);
  assert.throws(() => T.normalizedScenes({ shots: [] }, 3, 30), /no shots/);
  const scenes = T.normalizedScenes({ shots: [{ shot_id: 'a' }, { shot_id: 'b' }] }, 4, 20);
  assert.deepEqual(scenes.map(s => s.source_shot_id), ['a', 'b', 'a', 'b']);
  const job = { source_revision_id: 'rev1', blueprint: { shots: [] } };
  const opts = { scene_count: 6, duration_seconds: 30, fps: 30, width: 640, height: 360 };
  assert.equal(T.exportFingerprint(job, opts, { version: 'v1' }), T.exportFingerprint(job, opts, { version: 'v1' }));
  assert.notEqual(T.exportFingerprint(job, opts, { version: 'v1' }), T.exportFingerprint(job, opts, null));
});

test('export file guard rejects paths outside the output directory', () => {
  const db = fixtureDb();
  const outputDir = mkdtempSync(join(tmpdir(), 'l99-video-guard-'));
  const previousOutput = process.env.L99_VIDEO_OUTPUT_DIR;
  process.env.L99_VIDEO_OUTPUT_DIR = outputDir;
  try {
    ensureVideoExportSchema(db);
    const now = Date.now();
    db.prepare(`INSERT INTO story_video_exports (export_id,job_id,workspace_id,fingerprint,status,renderer,output_path,created_at,updated_at) VALUES ('exp_escape','job1','workspace_video_export','fp1','complete','r','/etc/hostname',?,?)`).run(now, now);
    assert.equal(getStoryVideoExportFile(db, 'exp_escape'), null);
    assert.equal(T.guardedOutputPath('/etc/hostname'), null);
    assert.ok(T.guardedOutputPath(join(outputDir, 'ok.mp4')));
  } finally {
    if (previousOutput === undefined) delete process.env.L99_VIDEO_OUTPUT_DIR;
    else process.env.L99_VIDEO_OUTPUT_DIR = previousOutput;
    db.close();
    rmSync(outputDir, { recursive: true, force: true });
  }
});

test('prune and delete remove only aged workspace exports and their files', () => {
  const db = fixtureDb();
  const outputDir = mkdtempSync(join(tmpdir(), 'l99-video-prune-'));
  const previousOutput = process.env.L99_VIDEO_OUTPUT_DIR;
  process.env.L99_VIDEO_OUTPUT_DIR = outputDir;
  try {
    ensureVideoExportSchema(db);
    const old = Date.now() - 40 * 24 * 60 * 60 * 1000;
    const insert = db.prepare(`INSERT INTO story_video_exports (export_id,job_id,workspace_id,fingerprint,status,renderer,output_path,created_at,updated_at) VALUES (?,?,?,?, 'complete','r',?,?,?)`);
    const oldFile = join(outputDir, 'old.mp4'); writeFileSync(oldFile, 'x');
    const otherFile = join(outputDir, 'other.mp4'); writeFileSync(otherFile, 'x');
    const freshFile = join(outputDir, 'fresh.mp4'); writeFileSync(freshFile, 'x');
    insert.run('exp_old', 'job1', 'workspace_video_export', 'fp_old', oldFile, old, old);
    insert.run('exp_other', 'job2', 'other_workspace', 'fp_other', otherFile, old, old);
    insert.run('exp_fresh', 'job3', 'workspace_video_export', 'fp_fresh', freshFile, Date.now(), Date.now());
    assert.deepEqual(pruneOldExports(db, { workspaceId: 'workspace_video_export' }), { removed: 1 });
    assert.equal(existsSync(oldFile), false);
    assert.equal(existsSync(otherFile), true);
    assert.equal(existsSync(freshFile), true);
    assert.ok(deleteStoryVideoExport(db, 'exp_fresh'));
    assert.equal(existsSync(freshFile), false);
    assert.equal(deleteStoryVideoExport(db, 'exp_missing'), null);
  } finally {
    if (previousOutput === undefined) delete process.env.L99_VIDEO_OUTPUT_DIR;
    else process.env.L99_VIDEO_OUTPUT_DIR = previousOutput;
    db.close();
    rmSync(outputDir, { recursive: true, force: true });
  }
});

test('explicit client review copy burns fixed watermark into every decoded frame without touching clean export', async () => {
  const db=fixtureDb();
  const outputDir=mkdtempSync(join(tmpdir(),'l99-review-copy-test-'));
  const prevOutput=process.env.L99_VIDEO_OUTPUT_DIR,prevNarration=process.env.L99_VIDEO_NARRATION;
  process.env.L99_VIDEO_OUTPUT_DIR=outputDir;process.env.L99_VIDEO_NARRATION='off';
  try {
    const job=createStoryVideoJob(db,{workspace_id:'workspace_video_export',mode:'cinematic_3d',quality:'draft',aspect_ratio:'16:9'});
    db.prepare("UPDATE story_video_jobs SET status='validated' WHERE job_id=?").run(job.job_id);
    const clean=await renderStoryVideoExport(db,job.job_id,{scene_count:1,duration_seconds:5,fps:12,width:320,height:180});
    const file=getStoryVideoExportFile(db,clean.export_id);
    const cleanBytes=readFileSync(file.path);
    const cleanRow=db.prepare('SELECT * FROM story_video_exports WHERE export_id=?').get(clean.export_id);
    const hash=createHash('sha256').update(cleanBytes).digest('hex');
    assert.equal(hash,clean.content_hash);
    assert.equal(clean.receipt.watermark,undefined);
    await assert.rejects(()=>renderStoryVideoReviewCopy(db,clean.export_id,{}),{code:'REVIEW_COPY_EXACT_SOURCE_REQUIRED'});
    await assert.rejects(()=>renderStoryVideoReviewCopy(db,clean.export_id,{expected_source_sha256:'0'.repeat(64)}),{code:'REVIEW_COPY_SOURCE_UNVERIFIED'});
    assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE name='story_video_review_copies'").get(),undefined);
    const corrupted=Buffer.from(cleanBytes); corrupted[corrupted.length-1]^=1;
    writeFileSync(file.path,corrupted);
    await assert.rejects(()=>renderStoryVideoReviewCopy(db,clean.export_id,{expected_source_sha256:hash}),{code:'REVIEW_COPY_SOURCE_HASH_MISMATCH'});
    writeFileSync(file.path,cleanBytes);
    const copy=await renderStoryVideoReviewCopy(db,clean.export_id,{expected_source_sha256:hash,watermark:'ignored'});
    assert.equal(copy.status,'complete');
    assert.equal(copy.review_only,true);assert.equal(copy.release_ready,false);
    assert.equal(copy.source_content_hash,hash);
    assert.equal(copy.receipt.watermark.text,'Juss & Co | StoryEngine | Review Copy');
    assert.equal(copy.receipt.watermark.method,'ffmpeg_drawtext_burn_in');
    assert.equal(copy.receipt.watermark.frame_count_preserved,60);
    assert.equal(copy.receipt.media_probe.verified,true);
    assert.equal(copy.receipt.media_probe.chapters,1);
    const review=await getStoryVideoReviewCopyFile(db,copy.review_id);
    assert.ok(review);assert.notEqual(review.path,file.path);
    assert.match(review.filename,/StoryEngine-Review-Copy-/);
    const reviewBytes=readFileSync(review.path);
    assert.equal(createHash('sha256').update(reviewBytes).digest('hex'),copy.content_hash);
    assert.notEqual(copy.content_hash,hash);
    // Actual decoded pixels, not metadata or an HTML overlay. The clean lower band is dark;
    // every frame of the review has visible white glyph pixels against the watermark badge.
    const decode=path=>spawnSync('ffmpeg',['-v','error','-i',path,'-vf','crop=320:40:0:140','-pix_fmt','gray','-f','rawvideo','-'],{maxBuffer:8*1024*1024});
    const cleanPixels=decode(file.path), reviewPixels=decode(review.path);
    assert.equal(cleanPixels.status,0,cleanPixels.stderr?.toString());
    assert.equal(reviewPixels.status,0,reviewPixels.stderr?.toString());
    const bytesPerFrame=320*40;
    assert.equal(cleanPixels.stdout.length,60*bytesPerFrame);
    assert.equal(reviewPixels.stdout.length,60*bytesPerFrame);
    for(let i=0;i<60;i++){
      const cleanBright=cleanPixels.stdout.subarray(i*bytesPerFrame,(i+1)*bytesPerFrame).filter(x=>x>200).length;
      const reviewBright=reviewPixels.stdout.subarray(i*bytesPerFrame,(i+1)*bytesPerFrame).filter(x=>x>200).length;
      assert.ok(reviewBright>=cleanBright+40,'visible watermark glyph pixels in decoded frame '+i);
    }
    assert.deepEqual(readFileSync(file.path),cleanBytes);
    assert.deepEqual(db.prepare('SELECT * FROM story_video_exports WHERE export_id=?').get(clean.export_id),cleanRow);
    assert.equal(getStoryVideoExportFile(db,copy.review_id),null); // cannot become a final/composition export
    const blockedRouter=createRouter();videoEngineRoutes(blockedRouter,db);
    const denied={method:'GET',url:'/api/video-engine/review-copies/'+copy.review_id+'/mp4',headers:{},auth:{role:'viewer',workspace_ids:['other-workspace']}};
    let finishDenied;const deniedDone=new Promise(resolve=>finishDenied=resolve);
    const deniedResponse={writeHead(status){this.statusCode=status;},end(body){this.body=String(body);this.writableEnded=true;finishDenied();}};
    blockedRouter.handle(denied,deniedResponse);await deniedDone;assert.equal(deniedResponse.statusCode,403);
    db.prepare("UPDATE story_video_jobs SET status='failed' WHERE job_id=?").run(job.job_id);
    await assert.rejects(()=>renderStoryVideoReviewCopy(db,clean.export_id,{expected_source_sha256:hash}),{code:'REVIEW_COPY_SOURCE_STALE'});
    db.prepare("UPDATE story_video_jobs SET status='validated' WHERE job_id=?").run(job.job_id);
    const again=await renderStoryVideoReviewCopy(db,clean.export_id,{expected_source_sha256:hash});
    assert.equal(again.review_id,copy.review_id);assert.equal(again.content_hash,copy.content_hash);assert.equal(again.reused,true);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM events WHERE event_type='video.review_copy.completed'").get().n,1);
    const reviewTamper=Buffer.from(reviewBytes);reviewTamper[reviewTamper.length-1]^=1;writeFileSync(review.path,reviewTamper);
    assert.equal(await getStoryVideoReviewCopyFile(db,copy.review_id),null);
    await assert.rejects(()=>renderStoryVideoReviewCopy(db,clean.export_id,{expected_source_sha256:hash}),{code:'REVIEW_COPY_CONFLICT'});
    assert.deepEqual(readFileSync(file.path),cleanBytes);
  } finally {
    if(prevOutput===undefined)delete process.env.L99_VIDEO_OUTPUT_DIR;else process.env.L99_VIDEO_OUTPUT_DIR=prevOutput;
    if(prevNarration===undefined)delete process.env.L99_VIDEO_NARRATION;else process.env.L99_VIDEO_NARRATION=prevNarration;
    db.close();rmSync(outputDir,{recursive:true,force:true});
  }
});

test('review copy endpoint denies wrong workspace and viewer before any derivative claim', async()=>{
  const db=fixtureDb();
  try {
    ensureVideoExportSchema(db);
    db.prepare("INSERT INTO story_video_exports(export_id,job_id,workspace_id,fingerprint,status,renderer,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)")
      .run('video_export_11111111-1111-1111-1111-111111111111','job','workspace_video_export','fp','complete','fixture',1,1);
    const router=createRouter();videoEngineRoutes(router,db);
    for(const auth of [{role:'creator',workspace_ids:['denied']},{role:'viewer',workspace_ids:['workspace_video_export']}]) {
      const payload=JSON.stringify({expected_source_sha256:'a'.repeat(64)});
      const req=Readable.from([Buffer.from(payload)]);
      Object.assign(req,{method:'POST',url:'/api/video-engine/exports/video_export_11111111-1111-1111-1111-111111111111/review-copy',
        headers:{'content-type':'application/json','content-length':String(Buffer.byteLength(payload))},
        auth:{actor_id:'fixture',tenant_id:'fixture',...auth}});
      let finish;const done=new Promise(resolve=>finish=resolve);
      const res={writeHead(status){this.statusCode=status;},end(body){this.body=String(body);this.writableEnded=true;finish();}};
      router.handle(req,res);await done;assert.equal(res.statusCode,403);
      assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE name='story_video_review_copies'").get(),undefined);
    }
  }finally{db.close();}
});
