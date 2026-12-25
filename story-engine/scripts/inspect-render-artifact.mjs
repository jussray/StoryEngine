// Offline artifact observation only. No worker, job, payment or publication calls.
import { parseArgs } from 'node:util';
import { writeFileSync } from 'node:fs';
import { inspectFrameChanges,inspectPriorTail,readBoundedLocalBytes } from '../lib/frameChangeEvidence.js';
const fail=code=>{throw new Error(code);};
function integer(v){if(typeof v!=='string'||!/^[1-9]\d{0,3}$/.test(v))fail('EXPECTED_FRAME_COUNT_REQUIRED');return Number(v);}
try {
  const {values:v}=parseArgs({strict:true,allowPositionals:false,options:{
    file:{type:'string'},frames:{type:'string'},'total-frames':{type:'string'},'require-motion':{type:'boolean',default:false},
    'prior-tail':{type:'string'},'prior-receipt':{type:'string'},'prior-receipt-sha256':{type:'string'},out:{type:'string'}
  }});
  if(!v.file)fail('LOCAL_ARTIFACT_REQUIRED');
  const frames=integer(v.frames),total=v['total-frames']===undefined?frames:integer(v['total-frames']);
  const priorOptions=[v['prior-tail'],v['prior-receipt'],v['prior-receipt-sha256']];
  if(priorOptions.some(Boolean)&&!priorOptions.every(Boolean))fail('PRIOR_TAIL_RECEIPT_AND_DIGEST_REQUIRED');
  const motion=inspectFrameChanges(v.file,frames,{expectedTotalFrames:total,requireMotion:v['require-motion']});
  let prior=null;
  if(priorOptions.every(Boolean)){
    const priorReceiptBytes=readBoundedLocalBytes(v['prior-receipt']);
    prior=inspectPriorTail(v.file,frames,{expectedTotalFrames:total,priorTailPath:v['prior-tail'],priorReceiptBytes,priorReceiptSha256:v['prior-receipt-sha256']});
    if(prior.current_artifact_sha256!==motion.artifact_sha256)fail('ARTIFACT_CHANGED_DURING_PROBE');
  }
  const receipt={scope:'offline_artifact_observation',motion,prior_boundary:prior,gpu_devices_before:null,gpu_devices_after:null,peak_vram_verified:false,storyengine_job_verified:false,loaded_weight_attestation_verified:false,publication_authority:false};
  const json=JSON.stringify(receipt,null,2)+'\n';
  if(v.out)writeFileSync(v.out,json,{flag:'wx',mode:0o600});
  process.stdout.write(json);
} catch(e){console.error('Artifact observation blocked: '+(/^[A-Z0-9_]+$/.test(e?.message)?e.message:'LOCAL_ARTIFACT_CHECK_FAILED'));process.exitCode=1;}
