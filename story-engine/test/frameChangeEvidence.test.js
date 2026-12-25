import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,writeFileSync,symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {inspectFrameChanges,inspectFrameArtifact,trimFrameArtifact,inspectPriorTail,validatePriorTailInput,readBoundedLocalBytes,gpuSnapshot} from '../lib/frameChangeEvidence.js';
const hash=b=>createHash('sha256').update(b).digest('hex');
const dir=mkdtempSync(join(tmpdir(),'frame-change-isolated-'));
const ff=(args)=>{const p=spawnSync('ffmpeg',['-nostdin','-v','error',...args],{timeout:30000,encoding:'utf8'});assert.equal(p.status,0,p.stderr);};
const video=(name,src,frames=48)=>{const p=join(dir,name+'.mp4');ff(['-f','lavfi','-i',src,'-frames:v',String(frames),'-c:v','libx264','-pix_fmt','yuv420p','-threads','1','-n',p]);return p;};
const still=video('still','color=c=blue:s=320x240:r=24'),moving=video('moving','testsrc2=size=320x240:rate=24'),padded=video('padded','testsrc2=size=320x240:rate=24',49);
const tail=join(dir,'tail.png');ff(['-i',still,'-vf','select=eq(n\\,47)','-frames:v','1','-c:v','png','-threads','1','-n',tail]);
const receipt=Buffer.from(JSON.stringify({scope:'direct_worker_diagnostic',publication_authority:false,delivery_tail_sha256:hash(readFileSync(tail)),boundary:{width:320,height:240,frame_rate:'24/1',delivery_frames:48},delivery:{width:320,height:240,frame_rate:'24/1',frame_count:48,tail_frame_sha256:hash(readFileSync(tail))}}));
test('real decoder distinguishes intended still and varying artifact, binds exact bytes',()=>{
 const s=inspectFrameChanges(still,48),m=inspectFrameChanges(moving,48);
 assert.equal(s.frame_change_observed,false);assert.equal(s.unique_sampled_rgb_frames,1);
 assert.equal(m.frame_change_observed,true);assert.ok(m.unique_sampled_rgb_frames>1);assert.equal(m.artifact_sha256,hash(readFileSync(moving)));assert.equal(m.decoded_total_frames,48);
 for(const x of [s,m]){assert.equal(x.motion_authenticity_verified,false);assert.equal(x.causal_synchronization_verified,false);assert.equal(x.publication_authority,false);}
});
test('motion-required only explicit; static stays valid for ordinary observation',()=>{assert.throws(()=>inspectFrameChanges(still,48,{requireMotion:true}),/SMOKE_FRAME_CHANGE_NOT_OBSERVED/);assert.equal(inspectFrameChanges(moving,48,{requireMotion:true}).frame_change_observed,true);});
test('exact count rejects extra/truncated frames, explicitly identified model padding retained',()=>{
 assert.throws(()=>inspectFrameChanges(padded,48),/MOTION_DECODE_FAILED/);assert.throws(()=>inspectFrameChanges(moving,49),/MOTION_DECODE_FAILED/);
 const p=inspectFrameChanges(padded,48,{expectedTotalFrames:49});assert.equal(p.decoded_frames,48);assert.equal(p.decoded_total_frames,49);
 assert.throws(()=>inspectFrameChanges(moving,0),/INVALID_MOTION_FRAME_COUNT/);
});
test('corrupt media and nonlocal/symlink are rejected',()=>{const bad=join(dir,'bad.mp4');writeFileSync(bad,'not video',{flag:'wx'});assert.throws(()=>inspectFrameChanges(bad,48),/MEDIA_CONTRACT_INVALID/);const link=join(dir,'link.mp4');symlinkSync(moving,link);assert.throws(()=>inspectFrameChanges(link,48),/INVALID_LOCAL_ARTIFACT/);assert.throws(()=>inspectFrameChanges('https://invalid.invalid/video.mp4',48));});
test('optional exact prior tail comparison is measured, never semantic continuity',()=>{
 const a=inspectPriorTail(still,48,{priorTailPath:tail,priorReceiptBytes:receipt,priorReceiptSha256:hash(receipt)});assert.equal(a.matching_supplied_media_contract,true);assert.equal(a.prior_receipt_authority_verified,false);assert.equal(a.semantic_continuity_verified,false);assert.equal(a.publication_authority,false);assert.equal(a.prior_tail_sha256,hash(readFileSync(tail)));assert.ok(a.mean_absolute_rgb_delta<3);
 const b=inspectPriorTail(moving,48,{priorTailPath:tail,priorReceiptBytes:receipt,priorReceiptSha256:hash(receipt)});assert.ok(b.mean_absolute_rgb_delta>a.mean_absolute_rgb_delta);
});
test('prior tail rejects wrong receipt/tail/contract',()=>{
 const params={priorTailPath:tail,priorReceiptBytes:receipt,priorReceiptSha256:hash(receipt)};
 assert.throws(()=>inspectPriorTail(still,48,{...params,priorReceiptSha256:'0'.repeat(64)}),/PRIOR_RECEIPT_DIGEST_MISMATCH/);
 const original=JSON.parse(receipt);const altered=Buffer.from(JSON.stringify({...original,delivery_tail_sha256:'0'.repeat(64),delivery:{...original.delivery,tail_frame_sha256:'0'.repeat(64)}}));assert.throws(()=>inspectPriorTail(still,48,{...params,priorReceiptBytes:altered,priorReceiptSha256:hash(altered)}),/PRIOR_TAIL_DIGEST_MISMATCH/);
 const other=video('other','color=c=blue:s=320x240:r=25');assert.throws(()=>inspectPriorTail(other,48,params),/PRIOR_MEDIA_CONTRACT_MISMATCH/);
});
test('strict GPU telemetry with missing, negative, strings, inconsistent and valid zero',()=>{
 assert.equal(gpuSnapshot(null),null);assert.deepEqual(gpuSnapshot({devices:[{type:'cuda',vram_total:100,vram_free:null},{type:'cuda',vram_total:0,vram_free:0},{type:'cuda',vram_total:'100',vram_free:-1},{type:'cuda',vram_total:100,vram_free:101},{type:'cuda',vram_total:Infinity,vram_free:NaN}]}).map(x=>[x.vram_total,x.vram_free]),[[100,null],[0,0],[null,null],[100,null],[null,null]]);
});
test('prior preflight validates exact caller receipt and decoded tail before any submit',()=>{const p={priorTailPath:tail,priorReceiptBytes:receipt,priorReceiptSha256:hash(receipt),width:320,height:240,fps:24,frames:48};assert.equal(validatePriorTailInput(p).tailSha256,hash(readFileSync(tail)));assert.throws(()=>validatePriorTailInput({...p,fps:25}),/PRIOR_MEDIA_CONTRACT_MISMATCH/);});
test('offline CLI emits nonauthorizing receipt; exclusive output write does not overwrite',()=>{
 const out=join(dir,'receipt.json'),cli=new URL('../scripts/inspect-render-artifact.mjs',import.meta.url);
 const args=[cli.pathname,'--file',moving,'--frames','48','--out',out];
 const a=spawnSync(process.execPath,args,{encoding:'utf8',timeout:30000});assert.equal(a.status,0,a.stderr);
 const bytes=readFileSync(out),r=JSON.parse(bytes);assert.equal(r.scope,'offline_artifact_observation');assert.equal(r.gpu_devices_before,null);assert.equal(r.storyengine_job_verified,false);assert.equal(r.publication_authority,false);assert.equal(r.motion.artifact_sha256,hash(readFileSync(moving)));
 const b=spawnSync(process.execPath,args,{encoding:'utf8',timeout:30000});assert.notEqual(b.status,0);assert.deepEqual(readFileSync(out),bytes);
 const c=spawnSync(process.execPath,[cli.pathname,'--file',moving,'--frames','48','--prior-tail',tail],{encoding:'utf8',timeout:30000});assert.notEqual(c.status,0);assert.match(c.stderr,/PRIOR_TAIL_RECEIPT_AND_DIGEST_REQUIRED/);
});
test('actual swap-and-restore during decoder still observes captured still bytes',()=>{
 const wrapper=join(dir,'swap-ffmpeg'),copy=join(dir,'still-made-for-race.mp4'),saved=join(dir,'original-still-saved.mp4'),moved=join(dir,'moving-displaced.mp4');
 writeFileSync(copy,readFileSync(still),{flag:'wx'});
 const q=s=>"'"+s.replaceAll("'","'\"'\"'")+"'";
 writeFileSync(wrapper,'#!/bin/sh\nset -eu\nmv '+q(copy)+' '+q(saved)+'\ncp '+q(moving)+' '+q(copy)+'\n/usr/bin/ffmpeg "$@"\nmv '+q(copy)+' '+q(moved)+'\nmv '+q(saved)+' '+q(copy)+'\n',{flag:'wx',mode:0o700});
 const proof=inspectFrameChanges(copy,48,{ffmpeg:wrapper});
 assert.equal(proof.artifact_sha256,hash(readFileSync(still)));assert.equal(proof.frame_change_observed,false);assert.equal(proof.unique_sampled_rgb_frames,1);assert.notEqual(hash(readFileSync(moved)),proof.artifact_sha256);
});
test('actual independently reencoded delivery tail is distinct and receipt must bind it',()=>{
 const model=inspectFrameArtifact(padded,48,{expectedTotalFrames:49});
 const delivered=join(dir,'reencoded.mp4');
 ff(['-i',padded,'-map','0:v:0','-an','-frames:v','48','-c:v','libx264','-crf','32','-pix_fmt','yuv420p','-threads','1','-n',delivered]);
 const d=inspectFrameArtifact(delivered,48);
 assert.equal(model.boundary.tail_frame_sha256,hash(model.png));assert.equal(d.boundary.tail_frame_sha256,hash(d.png));assert.notEqual(model.boundary.tail_frame_sha256,d.boundary.tail_frame_sha256);
 const p=join(dir,'delivery-real-tail.png');writeFileSync(p,d.png,{flag:'wx'});
 const prior=Buffer.from(JSON.stringify({scope:'direct_worker_diagnostic',publication_authority:false,delivery_tail_sha256:hash(d.png),boundary:model.boundary,delivery:d.boundary}));
 const ok=validatePriorTailInput({priorTailPath:p,priorReceiptBytes:prior,priorReceiptSha256:hash(prior),width:320,height:240,fps:24,frames:48});assert.equal(ok.tailSha256,hash(d.png));
 const bad=Buffer.from(JSON.stringify({...JSON.parse(prior),delivery_tail_sha256:hash(model.png)}));
 assert.throws(()=>validatePriorTailInput({priorTailPath:p,priorReceiptBytes:bad,priorReceiptSha256:hash(bad),width:320,height:240,fps:24,frames:48}),/PRIOR_RECEIPT_CONTRACT_INVALID/);
});
test('bounded receipt descriptor rejects oversized and leaf symlink before read',()=>{
 const tooBig=join(dir,'large-receipt');writeFileSync(tooBig,Buffer.alloc(1024*1024+1),{flag:'wx'});
 assert.throws(()=>readBoundedLocalBytes(tooBig),/INVALID_LOCAL_ARTIFACT/);const small=join(dir,'receipt-small');writeFileSync(small,receipt,{flag:'wx'});
 const alias=join(dir,'receipt-alias');symlinkSync(small,alias);assert.throws(()=>readBoundedLocalBytes(alias),/INVALID_LOCAL_ARTIFACT/);
 assert.deepEqual(readBoundedLocalBytes(small),receipt);
});
test('trim reads exact held source snapshot and wrong digest cannot produce output',()=>{
 const out=join(dir,'trim-bound.mp4');const source=inspectFrameChanges(padded,48,{expectedTotalFrames:49});
 const r=trimFrameArtifact(padded,out,48,{expectedSourceSha256:source.artifact_sha256});
 assert.equal(r.source_sha256,source.artifact_sha256);assert.equal(r.output_sha256,hash(readFileSync(out)));assert.equal(r.output_bytes,readFileSync(out).length);assert.equal(r.publication_authority,false);assert.equal(inspectFrameArtifact(out,48).boundary.frame_count,48);
 const before=readFileSync(out);assert.throws(()=>trimFrameArtifact(padded,out,48,{expectedSourceSha256:source.artifact_sha256}),/DELIVERY_OUTPUT_EXISTS_OR_UNAVAILABLE/);assert.deepEqual(readFileSync(out),before);
 const wrong=join(dir,'wrong-digest.mp4');assert.throws(()=>trimFrameArtifact(padded,wrong,48,{expectedSourceSha256:'0'.repeat(64)}),/ARTIFACT_HASH_MISMATCH/);assert.throws(()=>readFileSync(wrong),/ENOENT/);
});
