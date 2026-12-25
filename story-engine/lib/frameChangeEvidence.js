import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants, lstatSync, openSync, closeSync, readSync, writeSync, fstatSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';

const W=64,H=36,SIZE=W*H*3, MAX_FRAMES=905, MAX_ARTIFACT_BYTES=512*1024*1024;
const digest=b=>createHash('sha256').update(b).digest('hex');
const fail=code=>{throw new Error(code);};
const validHash=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const numericBytes=v=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0?v:null;

// Linux anonymous seekable snapshot: never pass the mutable caller path to a decoder,
// and never create/delete a named copy. Unsupported kernels/filesystems fail closed.
const LINUX_O_TMPFILE=0o20000000|constants.O_DIRECTORY;
function identity(st){return [st.dev,st.ino,st.size,st.mtimeNs,st.ctimeNs].join(':');}
function boundedSource(path,maxBytes,consume){
  if(typeof path!=='string'||!path||path.includes('\0')||typeof constants.O_NOFOLLOW!=='number')fail('INVALID_LOCAL_ARTIFACT');
  const file=resolve(path), leaf=lstatSync(file,{bigint:true});
  if(!leaf.isFile()||leaf.isSymbolicLink()||leaf.size<1n||leaf.size>BigInt(maxBytes))fail('INVALID_LOCAL_ARTIFACT');
  const fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const before=fstatSync(fd,{bigint:true});
    if(!before.isFile()||identity(before)!==identity(leaf)||before.size<1n||before.size>BigInt(maxBytes))fail('INVALID_LOCAL_ARTIFACT');
    const h=createHash('sha256'),buf=Buffer.allocUnsafe(1024*1024);
    let size=0;
    for(;;){
      const n=readSync(fd,buf,0,buf.length,size);if(!n)break;
      if(size+n>maxBytes)fail('INVALID_LOCAL_ARTIFACT');
      h.update(buf.subarray(0,n));consume(buf.subarray(0,n),size);size+=n;
    }
    if(BigInt(size)!==before.size||identity(before)!==identity(fstatSync(fd,{bigint:true}))||identity(before)!==identity(lstatSync(file,{bigint:true})))fail('ARTIFACT_CHANGED_DURING_PROBE');
    return {sha256:h.digest('hex'),bytes:size};
  }finally{closeSync(fd);}
}
export function readBoundedLocalBytes(path,maxBytes=1024*1024){
  if(!Number.isSafeInteger(maxBytes)||maxBytes<1||maxBytes>16*1024*1024)fail('INVALID_LOCAL_ARTIFACT_BOUND');
  const chunks=[];boundedSource(path,maxBytes,b=>chunks.push(Buffer.from(b)));return Buffer.concat(chunks);
}
function withSnapshot(path,maxBytes,action){
  if(process.platform!=='linux'||typeof constants.O_DIRECTORY!=='number')fail('IMMUTABLE_SNAPSHOT_UNAVAILABLE');
  let writable,readonly;
  try{
    try{writable=openSync(tmpdir(),LINUX_O_TMPFILE|constants.O_RDWR,0o600);}catch{fail('IMMUTABLE_SNAPSHOT_UNAVAILABLE');}
    const evidence=boundedSource(path,maxBytes,(bytes,offset)=>{
      let written=0;
      while(written<bytes.length){const n=writeSync(writable,bytes,written,bytes.length-written,offset+written);if(n<1)fail('IMMUTABLE_SNAPSHOT_WRITE_FAILED');written+=n;}
    });
    const snap=fstatSync(writable,{bigint:true});
    if(!snap.isFile()||snap.nlink!==0n||snap.size!==BigInt(evidence.bytes))fail('IMMUTABLE_SNAPSHOT_WRITE_FAILED');
    // Re-open the anonymous inode read-only, then close the only write handle.
    try{readonly=openSync('/proc/self/fd/'+writable,constants.O_RDONLY);}catch{fail('IMMUTABLE_SNAPSHOT_UNAVAILABLE');}
    if(identity(fstatSync(readonly,{bigint:true}))!==identity(snap))fail('IMMUTABLE_SNAPSHOT_WRITE_FAILED');
    closeSync(writable);writable=undefined;
    return action(readonly,evidence);
  }finally{if(readonly!==undefined)closeSync(readonly);if(writable!==undefined)closeSync(writable);}
}
const SNAPSHOT_INPUT='/proc/self/fd/3';
function run(bin,args,maxBuffer,encoding,fd,outputFd){
  const p=spawnSync(bin,args,{timeout:180000,maxBuffer,stdio:['ignore','pipe','pipe',fd,...(outputFd===undefined?[]:[outputFd])],...(encoding?{encoding}:{})});
  if(p.error||p.status!==0||p.signal)fail('MOTION_DECODE_FAILED');
  return p.stdout;
}
function parseRate(rate){
  if(typeof rate!=='string'||!/^\d+(?:\/\d+)?$/.test(rate))return null;
  const [n,d='1']=rate.split('/').map(Number);const value=n/Number(d);
  return Number.isFinite(value)&&value>0&&value<=120?value:null;
}
function videoContract(fd,ffprobe){
  let data;
  try{data=JSON.parse(run(ffprobe,['-v','error','-protocol_whitelist','file,pipe','-format_whitelist','mov,matroska,webm','-select_streams','v:0','-show_entries','stream=width,height,r_frame_rate','-of','json',SNAPSHOT_INPUT],65536,'utf8',fd));}catch{fail('MEDIA_CONTRACT_INVALID');}
  const s=data.streams?.[0];const fps=parseRate(s?.r_frame_rate);
  if(!s||!Number.isSafeInteger(s.width)||!Number.isSafeInteger(s.height)||s.width<1||s.width>1920||s.height<1||s.height>1920||fps===null)fail('MEDIA_CONTRACT_INVALID');
  return {width:s.width,height:s.height,fps,frame_rate:s.r_frame_rate};
}
function pixelDelta(a,b){
  let d=0;for(let i=0;i<SIZE;i++)d+=Math.abs(a[i]-b[i]);return d/SIZE;
}
function sampleVideo(file,frames,total,{ffmpeg='ffmpeg',ffprobe='ffprobe',includeTail=false}={}){
  if(!Number.isSafeInteger(frames)||frames<2||frames>MAX_FRAMES||!Number.isSafeInteger(total)||total<frames||total>MAX_FRAMES)fail('INVALID_MOTION_FRAME_COUNT');
  return withSnapshot(file,MAX_ARTIFACT_BYTES,(fd,before)=>{
    const contract=videoContract(fd,ffprobe);
    const raw=run(ffmpeg,['-nostdin','-v','error','-xerror','-protocol_whitelist','file,pipe','-format_whitelist','mov,matroska,webm','-i',SNAPSHOT_INPUT,'-map','0:v:0','-vf','scale=64:36:flags=area,format=rgb24','-frames:v',String(total+1),'-fps_mode','passthrough','-f','rawvideo','-threads','1','pipe:1'],SIZE*(total+1)+65536,undefined,fd);
    if(!Buffer.isBuffer(raw)||raw.length!==SIZE*total)fail('MOTION_DECODE_FAILED');
    let tailPng;
    if(includeTail){
      tailPng=run(ffmpeg,['-nostdin','-v','error','-xerror','-protocol_whitelist','file,pipe','-format_whitelist','mov,matroska,webm','-i',SNAPSHOT_INPUT,'-map','0:v:0','-vf','select=eq(n\\,'+(frames-1)+')','-frames:v','1','-c:v','png','-threads','1','-f','image2pipe','pipe:1'],16*1024*1024,undefined,fd);
      if(!Buffer.isBuffer(tailPng)||tailPng.length<8||!tailPng.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))fail('DELIVERY_TAIL_DECODE_FAILED');
    }
    return {before,contract,delivery:raw.subarray(0,SIZE*frames),frames,total,tailPng};
  });
}
function measure(sample){
  const hashes=new Set();let changed=0,max=0,sum=0;
  for(let i=0;i<sample.frames;i++){
    const current=sample.delivery.subarray(i*SIZE,(i+1)*SIZE);
    hashes.add(digest(current));
    if(i){const mean=pixelDelta(current,sample.delivery.subarray((i-1)*SIZE,i*SIZE));if(mean>=1)changed++;max=Math.max(max,mean);sum+=mean;}
  }
  return {sample_width:W,sample_height:H,decoded_frames:sample.frames,decoded_total_frames:sample.total,unique_sampled_rgb_frames:hashes.size,changed_frame_pairs:changed,mean_absolute_rgb_delta:sum/(sample.frames-1),max_pair_delta:max,threshold:1,frame_change_observed:changed>0,sample_sha256:digest(sample.delivery),artifact_sha256:sample.before.sha256,artifact_bytes:sample.before.bytes,width:sample.contract.width,height:sample.contract.height,fps:sample.contract.fps,motion_authenticity_verified:false,causal_synchronization_verified:false,semantic_continuity_verified:false,publication_authority:false};
}
export function inspectFrameChanges(file,frames,{expectedTotalFrames=frames,ffmpeg='ffmpeg',ffprobe='ffprobe',requireMotion=false}={}){
  const evidence=measure(sampleVideo(file,frames,expectedTotalFrames,{ffmpeg,ffprobe}));
  if(requireMotion===true&&!evidence.frame_change_observed)fail('SMOKE_FRAME_CHANGE_NOT_OBSERVED');
  return evidence;
}
// Explicit operator diagnostic, not an ordinary job/CLI path. Decode the same
// exact source digest that produced the raw evidence, never its later pathname.
export function trimFrameArtifact(file,target,frames,{expectedSourceSha256,ffmpeg='ffmpeg'}={}){
  if(!Number.isSafeInteger(frames)||frames<2||frames>MAX_FRAMES||!validHash(expectedSourceSha256)||typeof target!=='string'||!target.endsWith('.mp4'))fail('INVALID_DELIVERY_TRIM_CONTRACT');
  const out=resolve(target);
  return withSnapshot(file,MAX_ARTIFACT_BYTES,(fd,before)=>{
    if(before.sha256!==expectedSourceSha256)fail('ARTIFACT_HASH_MISMATCH');
    let outputFd;
    try {outputFd=openSync(out,constants.O_RDWR|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);}catch{fail('DELIVERY_OUTPUT_EXISTS_OR_UNAVAILABLE');}
    try{
      // The muxer sees only an exclusively created output fd, not a pathname.
      // Keep -n and use a seekable MP4 fd; a failed encode never becomes proof.
      run(ffmpeg,['-nostdin','-n','-v','error','-xerror','-protocol_whitelist','file,pipe','-format_whitelist','mov,matroska,webm','-i',SNAPSHOT_INPUT,'-map','0:v:0','-an','-frames:v',String(frames),'-c:v','libx264','-pix_fmt','yuv420p','-f','mp4','-fd','4','fd:'],1024*1024,undefined,fd,outputFd);
      const written=fstatSync(outputFd,{bigint:true});
      if(written.size<1n||written.size>BigInt(MAX_ARTIFACT_BYTES)||identity(written)!==identity(lstatSync(out,{bigint:true})))fail('DELIVERY_OUTPUT_UNVERIFIED');
      const h=createHash('sha256'),buf=Buffer.allocUnsafe(1024*1024);let size=0;
      for(;;){const n=readSync(outputFd,buf,0,buf.length,size);if(!n)break;if(size+n>MAX_ARTIFACT_BYTES)fail('DELIVERY_OUTPUT_UNVERIFIED');h.update(buf.subarray(0,n));size+=n;}
      if(BigInt(size)!==written.size||identity(written)!==identity(fstatSync(outputFd,{bigint:true}))||identity(written)!==identity(lstatSync(out,{bigint:true})))fail('DELIVERY_OUTPUT_UNVERIFIED');
      return {source_sha256:before.sha256,output_sha256:h.digest('hex'),output_bytes:size,publication_authority:false};
    }finally{closeSync(outputFd);}
  });
}
export function inspectFrameArtifact(file,frames,{expectedTotalFrames=frames,ffmpeg='ffmpeg',ffprobe='ffprobe',requireMotion=false}={}){
  const sample=sampleVideo(file,frames,expectedTotalFrames,{ffmpeg,ffprobe,includeTail:true});
  const evidence=measure(sample);
  if(requireMotion===true&&!evidence.frame_change_observed)fail('SMOKE_FRAME_CHANGE_NOT_OBSERVED');
  return {evidence,png:sample.tailPng,boundary:{frame_count:sample.total,delivery_frames:sample.frames,width:sample.contract.width,height:sample.contract.height,frame_rate:sample.contract.frame_rate,tail_frame_sha256:digest(sample.tailPng)}};
}
function receiptContract(r){
  const b=r?.boundary,d=r?.delivery;
  if(r?.scope!=='direct_worker_diagnostic'||r.publication_authority!==false||!validHash(r.delivery_tail_sha256)||!b||!d||
     !Number.isSafeInteger(b.width)||!Number.isSafeInteger(b.height)||!Number.isSafeInteger(b.delivery_frames)||b.delivery_frames<2||
     !validHash(d.tail_frame_sha256)||d.tail_frame_sha256!==r.delivery_tail_sha256||b.width!==d.width||b.height!==d.height||d.frame_count!==b.delivery_frames||parseRate(b.frame_rate)===null||parseRate(b.frame_rate)!==parseRate(d.frame_rate))fail('PRIOR_RECEIPT_CONTRACT_INVALID');
  return {width:b.width,height:b.height,fps:parseRate(b.frame_rate),frames:b.delivery_frames,tailHash:r.delivery_tail_sha256};
}
export function validatePriorTailInput({priorTailPath,priorReceiptBytes,priorReceiptSha256,width,height,fps,frames,ffmpeg='ffmpeg',ffprobe='ffprobe'}={}){
  if(!Buffer.isBuffer(priorReceiptBytes)||priorReceiptBytes.length<1||priorReceiptBytes.length>1024*1024||!validHash(priorReceiptSha256)||digest(priorReceiptBytes)!==priorReceiptSha256)fail('PRIOR_RECEIPT_DIGEST_MISMATCH');
  let receipt;try{receipt=JSON.parse(priorReceiptBytes.toString('utf8'));}catch{fail('PRIOR_RECEIPT_CONTRACT_INVALID');}
  const prior=receiptContract(receipt);
  if(prior.width!==width||prior.height!==height||prior.fps!==fps||prior.frames!==frames)fail('PRIOR_MEDIA_CONTRACT_MISMATCH');
  return withSnapshot(priorTailPath,16*1024*1024,(fd,before)=>{
    if(before.sha256!==prior.tailHash)fail('PRIOR_TAIL_DIGEST_MISMATCH');
    const meta=JSON.parse(run(ffprobe,['-v','error','-protocol_whitelist','file,pipe','-f','png_pipe','-select_streams','v:0','-show_entries','stream=width,height','-of','json',SNAPSHOT_INPUT],65536,'utf8',fd)).streams?.[0];
    if(meta?.width!==prior.width||meta?.height!==prior.height)fail('PRIOR_TAIL_GEOMETRY_MISMATCH');
    const rgb=run(ffmpeg,['-nostdin','-v','error','-xerror','-protocol_whitelist','file,pipe','-f','png_pipe','-i',SNAPSHOT_INPUT,'-map','0:v:0','-vf','scale=64:36:flags=area,format=rgb24','-frames:v','2','-fps_mode','passthrough','-f','rawvideo','-threads','1','pipe:1'],SIZE*2+65536,undefined,fd);
    if(!Buffer.isBuffer(rgb)||rgb.length!==SIZE)fail('PRIOR_TAIL_DECODE_FAILED');
    return {tailSha256:before.sha256,rgb};
  });
}
export function inspectPriorTail(file,frames,{expectedTotalFrames=frames,priorTailPath,priorReceiptBytes,priorReceiptSha256,ffmpeg='ffmpeg',ffprobe='ffprobe'}={}){
  const current=sampleVideo(file,frames,expectedTotalFrames,{ffmpeg,ffprobe});
  const prior=validatePriorTailInput({priorTailPath,priorReceiptBytes,priorReceiptSha256,...current.contract,frames,ffmpeg,ffprobe});
  const first=current.delivery.subarray(0,SIZE);
  return {prior_receipt_sha256:priorReceiptSha256,prior_tail_sha256:prior.tailSha256,current_artifact_sha256:current.before.sha256,matching_supplied_media_contract:true,sample_width:W,sample_height:H,first_frame_sample_sha256:digest(first),prior_tail_sample_sha256:digest(prior.rgb),mean_absolute_rgb_delta:pixelDelta(prior.rgb,first),sample_pixels_equal:prior.rgb.equals(first),prior_receipt_authority_verified:false,semantic_continuity_verified:false,publication_authority:false};
}
export function gpuSnapshot(stats){
  if(!Array.isArray(stats?.devices))return null;
  return stats.devices.filter(d=>d&&typeof d==='object'&&!Array.isArray(d)).slice(0,64).map(d=>{
    const total=numericBytes(d.vram_total),free=numericBytes(d.vram_free);
    return {type:typeof d.type==='string'?d.type.slice(0,64):null,name:typeof d.name==='string'?d.name.slice(0,128):null,vram_total:total,vram_free:free!==null&&total!==null&&free>total?null:free};
  });
}
