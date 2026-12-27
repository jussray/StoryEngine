// lib/videoExport.js
// Deterministic, zero-provider MP4 assembly for validated Story Video jobs.

import { createHash, randomUUID } from 'node:crypto';
import {
  copyFileSync,
  createReadStream,
  existsSync,
  lstatSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve, sep } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

import { getStoryVideoJob } from './videoEngine.js';
import { deriveShotContinuityGate } from './videoShotContinuityGate.js';
import { log } from '../models/eventModel.js';

const EXPORT_SCHEMA_VERSION = '1.2.0';
const RENDERER_VERSION = 'ffmpeg_ffprobe_ken_burns_espeak_v3';
const DEFAULT_SCENE_COUNT = 6;
const DEFAULT_DURATION_SECONDS = 30;
const DEFAULT_FPS = 30;
const DEFAULT_WIDTH = 640;
const DEFAULT_HEIGHT = 360;
const activeExports = new WeakMap();
let toolingAvailable = null;
let narrationCache = { at: 0, key: '', value: null };
const NARRATION_CACHE_MS = 60_000;
const RENDERING_STALE_MS = 5 * 60 * 1000;
const EXPORT_ID_PATTERN = /^video_export_[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function safeJson(value, fallback = {}) {
  try { return JSON.parse(value || ''); } catch { return fallback; }
}

function text(value, fallback = '') {
  return String(value ?? '').replace(/\s+/g, ' ').trim() || fallback;
}

function clampInt(value, min, max, fallback) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? Math.max(min, Math.min(max, parsed)) : fallback;
}

function hash(value) {
  return createHash('sha256').update(Buffer.isBuffer(value) || typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');
}

function ffmpegBinary() {
  return text(process.env.L99_VIDEO_FFMPEG_BINARY, 'ffmpeg');
}

function ffprobeBinary() {
  return text(process.env.L99_VIDEO_FFPROBE_BINARY, 'ffprobe');
}

function estimateEspeakSpeed(narration, durationSeconds) {
  const words = text(narration).split(/\s+/).filter(Boolean).length;
  if (!words || !(durationSeconds > 0)) return 155;
  return Math.min(400, Math.max(155, Math.ceil(words * 60 / durationSeconds)));
}
function detectNarration() {
  if (/^(off|false|0)$/i.test(text(process.env.L99_VIDEO_NARRATION))) return null;
  const binary = text(process.env.L99_VIDEO_ESPEAK_BINARY, 'espeak-ng');
  const now = Date.now();
  if (narrationCache.key === binary && now - narrationCache.at < NARRATION_CACHE_MS) return narrationCache.value;
  const probe = spawnSync(binary, ['--version'], { encoding: 'utf8', timeout: 3000 });
  const value = probe.status === 0 ? { binary, version: text(probe.stdout || probe.stderr, binary) } : null;
  narrationCache = { at: now, key: binary, value };
  return value;
}
async function hashFile(path) {
  return new Promise((resolveHash, rejectHash) => {
    const digest = createHash('sha256');
    const stream = createReadStream(path);
    stream.on('data', chunk => digest.update(chunk));
    stream.on('end', () => resolveHash(digest.digest('hex')));
    stream.on('error', rejectHash);
  });
}
function abortCheck(signal) {
  if (signal?.aborted) throw Object.assign(new Error('Video export aborted.'), {code:'EXPORT_ABORTED'});
}
async function runMedia(binary,args,signal) {
  abortCheck(signal);
  return new Promise((resolveRun,rejectRun)=>{
    const child=spawn(binary,args,{stdio:['ignore','ignore','pipe'],signal});
    let stderr='';
    child.stderr.on('data',chunk=>{if(stderr.length<4*1024*1024) stderr+=chunk.toString();});
    child.once('error',error=>{if(!signal?.aborted) rejectRun(error);});
    child.once('close',code=>{if(signal?.aborted) rejectRun(Object.assign(new Error('Video export aborted.'),{code:'EXPORT_ABORTED'}));else resolveRun({code,stderr});});
  });
}
async function narrationTrack(scenes,tts,temp,signal,progress) {
  if (!tts) return {path:null,count:0};
  const paths=[];let count=0;
  for (const [i,scene] of scenes.entries()) {
    abortCheck(signal);
    const raw=join(temp,'raw-'+i+'.wav'), out=join(temp,'audio-'+i+'.wav'), script=join(temp,'text-'+i+'.txt');
    writeFileSync(script,scene.narration);
    const speed=estimateEspeakSpeed(scene.narration,scene.duration_seconds);
    const voice=await runMedia(tts.binary,['-v','en-us','-s',String(speed),'-w',raw,'-f',script],signal);
    let padded=null;
    if(voice.code===0 && existsSync(raw)) padded=await runMedia(ffmpegBinary(),['-y','-v','error','-i',raw,'-af','apad','-t',String(scene.duration_seconds),'-ar','44100','-ac','2',out],signal);
    if(padded?.code===0 && existsSync(out)) count++;
    else {
      const silent=await runMedia(ffmpegBinary(),['-y','-v','error','-f','lavfi','-i','anullsrc=r=44100:cl=stereo','-t',String(scene.duration_seconds),out],signal);
      if(silent.code!==0) throw new Error('Silent scene audio failed.');
    }
    paths.push(out);progress('narration',i+1,scenes.length);
  }
  const path=join(temp,'narration.wav');
  const args=['-y','-v','error',...paths.flatMap(p=>['-i',p]),'-filter_complex',paths.map((_,i)=>'['+i+':a]').join('')+'concat=n='+paths.length+':v=0:a=1[out]','-map','[out]',path];
  if((await runMedia(ffmpegBinary(),args,signal)).code!==0) throw new Error('Narration assembly failed.');
  return {path,count};
}
function outputDirectory() {
  return resolve(process.env.L99_VIDEO_OUTPUT_DIR || join(process.cwd(), 'var', 'video-exports'));
}

function assertOpenSourceMediaToolingAvailable() {
  if (toolingAvailable === true) return;
  const ffmpegProbe = spawnSync(ffmpegBinary(), ['-version'], { encoding: 'utf8' });
  const ffprobeProbe = spawnSync(ffprobeBinary(), ['-version'], { encoding: 'utf8' });
  if (ffmpegProbe.error || ffmpegProbe.status !== 0 || ffprobeProbe.error || ffprobeProbe.status !== 0) {
    const error = new Error('ffmpeg and ffprobe are required for deterministic MP4 export and verification.');
    error.code = 'FFMPEG_UNAVAILABLE';
    throw error;
  }
  toolingAvailable = true;
}

function probeRenderedMedia(filePath, expected) {
  const result = spawnSync(ffprobeBinary(), [
    '-v', 'error',
    '-show_entries', 'format=duration:stream=index,codec_type,codec_name,width,height',
    '-show_chapters', '-of', 'json',
    filePath
  ], { encoding: 'utf8' });
  if (result.error || result.status !== 0) {
    throw new Error(`ffprobe verification failed: ${text(result.stderr, result.error?.message || 'unknown ffprobe error')}`);
  }
  let probe;
  try {
    probe = JSON.parse(result.stdout || '{}');
  } catch {
    throw new Error('ffprobe verification failed: invalid JSON output.');
  }
  const streams = Array.isArray(probe.streams) ? probe.streams : [];
  const video = streams.find(stream => stream.codec_type === 'video');
  const audio = streams.find(stream => stream.codec_type === 'audio');
  const subtitles = streams.find(stream => stream.codec_type === 'subtitle');
  if (!video) throw new Error('ffprobe verification failed: rendered export has no video stream.');
  if (!audio) throw new Error('ffprobe verification failed: rendered export has no audio stream.');
  if (!subtitles) throw new Error('ffprobe verification failed: rendered export has no embedded caption stream.');
  if (Number(video.width) !== expected.width || Number(video.height) !== expected.height) {
    throw new Error(`ffprobe verification failed: expected ${expected.width}x${expected.height}, received ${video.width}x${video.height}.`);
  }
  const duration = Number(probe.format?.duration || 0);
  if (!Number.isFinite(duration) || Math.abs(duration - expected.duration_seconds) > 0.25) {
    throw new Error(`ffprobe verification failed: expected ${expected.duration_seconds}s, received ${duration || 0}s.`);
  }
  if (!Array.isArray(probe.chapters) || probe.chapters.length !== expected.scene_count) throw new Error('ffprobe verification failed: chapter count mismatch.');
  return {
    chapters: probe.chapters.length,
    verifier: 'ffprobe',
    verified: true,
    duration_seconds: duration,
    dimensions: { width: Number(video.width), height: Number(video.height) },
    streams: streams.map(stream => ({
      index: Number(stream.index),
      codec_type: stream.codec_type,
      codec_name: stream.codec_name || null
    }))
  };
}

export function ensureVideoExportSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS story_video_exports (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      export_id TEXT NOT NULL UNIQUE,
      job_id TEXT NOT NULL,
      workspace_id TEXT NOT NULL,
      fingerprint TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'planned',
      renderer TEXT NOT NULL,
      output_path TEXT,
      content_hash TEXT,
      byte_size INTEGER NOT NULL DEFAULT 0,
      duration_seconds INTEGER NOT NULL DEFAULT 0,
      scene_count INTEGER NOT NULL DEFAULT 0,
      actual_cost_usd REAL NOT NULL DEFAULT 0,
      receipt_json TEXT NOT NULL DEFAULT '{}',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_story_video_exports_job_fingerprint
      ON story_video_exports(job_id, fingerprint);
    CREATE INDEX IF NOT EXISTS idx_story_video_exports_workspace
      ON story_video_exports(workspace_id, created_at);
  `);
}

function normalizedScenes(blueprint, sceneCount, durationSeconds) {
  const sourceShots = Array.isArray(blueprint?.shots) ? blueprint.shots.filter(Boolean) : [];
  if (!sourceShots.length) throw new Error('Validated video blueprint has no shots to render.');
  const perScene = durationSeconds / sceneCount;
  return Array.from({ length: sceneCount }, (_, index) => {
    const source = sourceShots[index % sourceShots.length];
    return {
      scene_index: index + 1,
      source_shot_id: source.shot_id || null,
      duration_seconds: perScene,
      narration: text(source.narration || source.action, 'Story scene'),
      emotion: text(source.emotion, 'story'),
      intensity: text(source.intensity, 'medium'),
      camera_move: text(source.camera_move, index % 2 ? 'pan_right' : 'push_in'),
      characters: Array.isArray(source.characters) ? source.characters.slice(0, 3) : []
    };
  });
}

function visualBibleHash(blueprint) {
  return hash({
    characters: blueprint.character_bible || [],
    world: blueprint.world_bible || {},
    visual_style: blueprint.visual_style,
    aspect_ratio: blueprint.aspect_ratio
  });
}

function parseHexColor(value, fallback) {
  const match = /^#([0-9a-f]{6})$/i.exec(String(value || ''));
  const hex = match ? match[1] : fallback.replace('#', '');
  return [0, 2, 4].map(offset => Number.parseInt(hex.slice(offset, offset + 2), 16));
}

function setPixel(buffer, width, height, x, y, rgb) {
  if (x < 0 || y < 0 || x >= width || y >= height) return;
  const offset = (y * width + x) * 3;
  buffer[offset] = rgb[0];
  buffer[offset + 1] = rgb[1];
  buffer[offset + 2] = rgb[2];
}

function fillCircle(buffer, width, height, centerX, centerY, radius, rgb) {
  const r2 = radius * radius;
  for (let y = Math.max(0, centerY - radius); y <= Math.min(height - 1, centerY + radius); y += 1) {
    for (let x = Math.max(0, centerX - radius); x <= Math.min(width - 1, centerX + radius); x += 1) {
      const dx = x - centerX;
      const dy = y - centerY;
      if ((dx * dx) + (dy * dy) <= r2) setPixel(buffer, width, height, x, y, rgb);
    }
  }
}

function fillRect(buffer, width, height, x0, y0, x1, y1, rgb) {
  for (let y = Math.max(0, y0); y < Math.min(height, y1); y += 1) {
    for (let x = Math.max(0, x0); x < Math.min(width, x1); x += 1) {
      setPixel(buffer, width, height, x, y, rgb);
    }
  }
}

function deterministicFramePpm(blueprint, scene, width = DEFAULT_WIDTH, height = DEFAULT_HEIGHT) {
  const theme = blueprint.preview_theme || {};
  const bg = parseHexColor(theme.bg, '#09080d');
  const accent = parseHexColor(theme.accent, '#a77cff');
  const panel = parseHexColor(theme.panel, '#15121d');
  const pixels = Buffer.alloc(width * height * 3);
  const seed = createHash('sha256')
    .update(`${visualBibleHash(blueprint)}:${scene.scene_index}:${scene.source_shot_id || ''}`)
    .digest();

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const depth = y / Math.max(1, height - 1);
      const shimmer = ((x + (scene.scene_index * 29)) % 97) / 97;
      const tint = [[0.65,0.7,1.1],[1.2,0.95,0.8],[1.2,1.2,1.25],[1.15,0.8,0.7]][scene.scene_index % 4];
      const rgb = [0, 1, 2].map(channel => Math.max(0, Math.min(255,
        Math.round(((bg[channel] * (1 - depth * 0.35)) + (panel[channel] * depth * 0.35) + (accent[channel] * shimmer * 0.05))*tint[channel])
      )));
      const star = scene.scene_index % 4 === 0 && depth < 0.55 && ((x*17+y*31+seed[(x+y)%32]*13)%8191)<3;
      setPixel(pixels, width, height, x, y, star ? [220,225,245] : rgb);
    }
  }

  const glowX = Math.round(width * (0.62 + ((seed[0] / 255) * 0.18)));
  const glowY = Math.round(height * (0.18 + ((seed[1] / 255) * 0.18)));
  fillCircle(pixels, width, height, glowX, glowY, Math.round(height * 0.12), accent);

  const horizon = Math.round(height * 0.72);
  fillRect(pixels, width, height, 0, horizon, width, height, panel);
  const characterCount = Math.max(1, Math.min(3, scene.characters.length || blueprint.character_bible?.length || 1));
  for (let index = 0; index < characterCount; index += 1) {
    const x = Math.round(width * (0.25 + (index * 0.22)) + ((scene.scene_index % 3) - 1) * 5);
    const bodyTop = Math.round(height * 0.46);
    const bodyBottom = Math.round(height * 0.76);
    const bodyWidth = Math.round(width * 0.055);
    const characterHash = createHash('sha256')
      .update(text(scene.characters[index] || blueprint.character_bible?.[index]?.name, `character-${index}`))
      .digest();
    const color = [
      Math.min(255, 80 + characterHash[0] % 150),
      Math.min(255, 80 + characterHash[1] % 150),
      Math.min(255, 80 + characterHash[2] % 150)
    ];
    fillRect(pixels, width, height, x - bodyWidth, bodyTop, x + bodyWidth, bodyBottom, color);
    const headY=bodyTop-Math.round(height*0.05), radius=Math.round(height*0.045);
    fillCircle(pixels,width,height,x,headY,radius,color);
    fillCircle(pixels,width,height,x,headY-Math.round(radius*0.45),Math.round(radius*0.8),color.map(c=>Math.round(c*0.45)));
  }

  const header = Buffer.from(`P6\n${width} ${height}\n255\n`, 'ascii');
  return Buffer.concat([header, pixels]);
}

function srtTimestamp(seconds) {
  const milliseconds = Math.round(seconds * 1000);
  const hours = Math.floor(milliseconds / 3600000);
  const minutes = Math.floor((milliseconds % 3600000) / 60000);
  const secs = Math.floor((milliseconds % 60000) / 1000);
  const millis = milliseconds % 1000;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')},${String(millis).padStart(3, '0')}`;
}

function captionsFor(scenes) {
  let elapsed = 0;
  return scenes.map((scene, index) => {
    const start = elapsed;
    elapsed += scene.duration_seconds;
    const body = text(scene.narration, 'Story scene').replace(/-->/g, '→');
    return `${index + 1}\n${srtTimestamp(start)} --> ${srtTimestamp(elapsed)}\n${body}\n`;
  }).join('\n');
}

function buildChaptersFile(scenes) {
  let elapsed = 0;
  return ';FFMETADATA1\n' + scenes.map((scene, i) => {
    const start = Math.round(elapsed * 1000);
    elapsed += scene.duration_seconds;
    return '[CHAPTER]\nTIMEBASE=1/1000\nSTART=' + start + '\nEND=' + Math.round(elapsed * 1000) + '\ntitle=Scene ' + (i + 1) + '\n';
  }).join('');
}

function exportFingerprint(job, options, tts) {
  return hash({
    schema_version: EXPORT_SCHEMA_VERSION,
    renderer: RENDERER_VERSION,
    source_revision_id: job.source_revision_id,
    blueprint_hash: hash(job.blueprint || {}),
    scene_count: options.scene_count,
    duration_seconds: options.duration_seconds,
    fps: options.fps,
    width: options.width,
    height: options.height,
    provider_generation: false,
    verification: 'ffprobe_required',
    narration_mode: tts ? 'local_tts' : 'silent_fallback',
    tts_version: tts?.version || null
  });
}

function hydrate(row, reused = false) {
  if (!row) return null;
  const receipt = safeJson(row.receipt_json, {});
  return {
    export_id: row.export_id,
    job_id: row.job_id,
    workspace_id: row.workspace_id,
    fingerprint: row.fingerprint,
    status: row.status,
    renderer: row.renderer,
    content_hash: row.content_hash || null,
    byte_size: Number(row.byte_size || 0),
    duration_seconds: Number(row.duration_seconds || 0),
    scene_count: Number(row.scene_count || 0),
    actual_cost_usd: Number(row.actual_cost_usd || 0),
    receipt,
    reused,
    download_url: row.status === 'complete' ? `/api/video-engine/exports/${encodeURIComponent(row.export_id)}/mp4` : null,
    created_at: row.created_at,
    updated_at: row.updated_at
  };
}

export function getStoryVideoExport(db, exportId) {
  ensureVideoExportSchema(db);
  return hydrate(db.prepare('SELECT * FROM story_video_exports WHERE export_id=?').get(exportId));
}

function guardedOutputPath(outputPath) {
  if (!outputPath) return null;
  const resolved = resolve(outputPath);
  const allowed = outputDirectory();
  if (resolved !== allowed && !resolved.startsWith(allowed + sep)) return null;
  return resolved;
}

function completedExportPath(row) {
  if (row?.status !== 'complete' || !EXPORT_ID_PATTERN.test(row.export_id ?? '') || !row.output_path) return null;
  const path = join(outputDirectory(), `${row.export_id}.mp4`);
  if (resolve(row.output_path) !== path) return null;
  try {
    const info = lstatSync(path);
    return info.isFile() && info.size > 0 && info.size === Number(row.byte_size) ? path : null;
  } catch {
    return null;
  }
}

export function getStoryVideoExportFile(db, exportId) {
  ensureVideoExportSchema(db);
  const row = db.prepare('SELECT * FROM story_video_exports WHERE export_id=?').get(exportId);
  const path = completedExportPath(row);
  if (!path) return null;
  return { path, filename: basename(path), export: hydrate(row) };
}

export function deleteStoryVideoExport(db, exportId) {
  ensureVideoExportSchema(db);
  const row = db.prepare('SELECT * FROM story_video_exports WHERE export_id=?').get(exportId);
  if (!row) return null;
  const resolved = guardedOutputPath(row.output_path);
  if (resolved && existsSync(resolved)) { try { unlinkSync(resolved); } catch { /* best effort */ } }
  db.prepare('DELETE FROM story_video_exports WHERE export_id=?').run(exportId);
  return hydrate(row);
}

export function pruneOldExports(db, { maxAgeMs = 30 * 24 * 60 * 60 * 1000, workspaceId = null } = {}) {
  ensureVideoExportSchema(db);
  const cutoff = Date.now() - maxAgeMs;
  const rows = workspaceId
    ? db.prepare(`SELECT export_id, output_path FROM story_video_exports WHERE workspace_id=? AND status IN ('complete','failed') AND created_at < ?`).all(workspaceId, cutoff)
    : db.prepare(`SELECT export_id, output_path FROM story_video_exports WHERE status IN ('complete','failed') AND created_at < ?`).all(cutoff);
  let removed = 0;
  for (const row of rows) {
    const resolved = guardedOutputPath(row.output_path);
    if (resolved && existsSync(resolved)) { try { unlinkSync(resolved); } catch { /* best effort */ } }
    db.prepare('DELETE FROM story_video_exports WHERE export_id=?').run(row.export_id);
    removed += 1;
  }
  return { removed };
}

async function waitForExistingExport(db, jobId, fingerprint, signal, progress) {
  const deadline = Date.now() + RENDERING_STALE_MS;
  while (Date.now() < deadline) {
    abortCheck(signal);
    await new Promise(resolveWait => setTimeout(resolveWait, 500));
    const row = db.prepare('SELECT * FROM story_video_exports WHERE job_id=? AND fingerprint=?').get(jobId, fingerprint);
    if (completedExportPath(row)) {
      progress?.('complete', 1, 1);
      return hydrate(row, true);
    }
    if (row?.status === 'failed') throw new Error('Parallel export attempt failed.');
    if (!row) throw new Error('Parallel export attempt disappeared.');
  }
  throw new Error('Timed out waiting for parallel export to complete.');
}

export async function renderStoryVideoExport(db, jobId, input = {}) {
  // Serialize exports per database/job. Independent callers keep their own abort signal.
  let active=activeExports.get(db);
  if (!active) { active=new Map(); activeExports.set(db,active); }
  while(active.has(jobId)) {
    abortCheck(input.signal);
    await active.get(jobId).catch(()=>{});
  }
  abortCheck(input.signal);
  const task=renderExportInternal(db,jobId,input);
  active.set(jobId,task);
  try { return await task; } finally { if(active.get(jobId)===task) active.delete(jobId); }
}
async function renderExportInternal(db, jobId, input = {}) {
  ensureVideoExportSchema(db);
  const job = getStoryVideoJob(db, jobId);
  if (!job) throw new Error('Video job not found.');
  if (job.status !== 'validated') throw new Error('Video job must pass Playwright validation before MP4 export.');
  if (Number(job.estimated_cost_usd || 0) !== 0 || Number(job.actual_cost_usd || 0) !== 0) {
    throw new Error('Zero-provider export refuses a job with non-zero provider cost.');
  }

  const options = {
    scene_count: clampInt(input.scene_count, 1, 12, DEFAULT_SCENE_COUNT),
    duration_seconds: clampInt(input.duration_seconds, 5, 60, DEFAULT_DURATION_SECONDS),
    fps: clampInt(input.fps, 12, 60, DEFAULT_FPS),
    width: clampInt(input.width, 320, 1920, DEFAULT_WIDTH),
    height: clampInt(input.height, 180, 1080, DEFAULT_HEIGHT)
  };
  if (options.duration_seconds % options.scene_count !== 0) {
    throw new Error('duration_seconds must divide evenly by scene_count for deterministic export.');
  }

  const signal=input.signal;
  const progress=(phase,current,total)=>{try{input.onProgress?.({phase,current,total,percent:Math.round(current/total*100)});}catch{}};
  abortCheck(signal);
  const tts=detectNarration();
  const fingerprint = exportFingerprint(job, options, tts);
  const existing = db.prepare('SELECT * FROM story_video_exports WHERE job_id=? AND fingerprint=?').get(jobId, fingerprint);
  if (completedExportPath(existing)) {
    return hydrate(existing, true);
  }

  assertOpenSourceMediaToolingAvailable();
  const scenes = normalizedScenes(job.blueprint, options.scene_count, options.duration_seconds);
  const exportId = existing?.export_id || `video_export_${randomUUID()}`;
  if (!EXPORT_ID_PATTERN.test(exportId)) throw new Error('Invalid stored video export ID.');
  const now = Date.now();
  // Atomic cross-process claim: only one caller flips the row to rendering.
  // A rendering row older than the stale window may be reclaimed (crashed owner).
  let claimed = false;
  if (existing) {
    const result = db.prepare(`UPDATE story_video_exports SET status='rendering',output_path=NULL,content_hash=NULL,byte_size=0,receipt_json='{}',updated_at=? WHERE export_id=? AND (status != 'rendering' OR updated_at < ?)`)
      .run(now, exportId, now - RENDERING_STALE_MS);
    claimed = Number(result.changes) > 0;
  } else {
    try {
      db.prepare(`INSERT INTO story_video_exports (export_id,job_id,workspace_id,fingerprint,status,renderer,output_path,content_hash,byte_size,duration_seconds,scene_count,actual_cost_usd,receipt_json,created_at,updated_at) VALUES (?,?,?,?,'rendering',?,NULL,NULL,0,?,?,0,'{}',?,?)`)
        .run(exportId, jobId, job.workspace_id, fingerprint, RENDERER_VERSION, options.duration_seconds, options.scene_count, now, now);
      claimed = true;
    } catch (error) {
      if (!/UNIQUE constraint failed/i.test(String(error?.message || ''))) throw error;
    }
  }
  if (!claimed) return waitForExistingExport(db, jobId, fingerprint, signal, progress);

  const temp = mkdtempSync(join(tmpdir(), 'l99-video-export-'));
  const finalDir = outputDirectory();
  mkdirSync(finalDir, { recursive: true });
  const finalPath = join(finalDir, `${exportId}.mp4`);

  try {
    const framePaths = scenes.map((scene, index) => {
      const framePath = join(temp, `scene-${String(index + 1).padStart(2, '0')}.ppm`);
      writeFileSync(framePath, deterministicFramePpm(job.blueprint, scene, options.width, options.height));
      return framePath;
    });
    const concatPath = join(temp, 'frames.txt');
    writeFileSync(concatPath, framePaths.map(file => `file '${file.replaceAll("'", "'\\''")}'`).join('\n') + '\n', 'utf8');
    const captionsPath = join(temp, 'captions.srt');
    writeFileSync(captionsPath, captionsFor(scenes), 'utf8');
    const chaptersPath=join(temp,'chapters.ffmeta');
    writeFileSync(chaptersPath, buildChaptersFile(scenes));
    const narration=await narrationTrack(scenes,tts,temp,signal,progress);
    const tempOutput = join(temp, 'render.mp4');
    const framesPerScene = Math.round((options.duration_seconds / options.scene_count) * options.fps);
    const filter = `zoompan=z='min(zoom+0.0008,1.08)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${framesPerScene}:s=${options.width}x${options.height}:fps=${options.fps}`;
    const args = [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'concat', '-safe', '0', '-i', concatPath,
      ...(narration.path ? ['-i',narration.path] : ['-f','lavfi','-t',String(options.duration_seconds),'-i','anullsrc=channel_layout=stereo:sample_rate=44100']),
      '-i', captionsPath, '-f','ffmetadata','-i',chaptersPath,'-map_chapters','3',
      '-map', '0:v:0', '-map', '1:a:0', '-map', '2:s:0',
      '-vf', filter,
      '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '96k',
      '-c:s', 'mov_text', '-metadata:s:s:0', 'language=eng',
      '-t', String(options.duration_seconds), '-movflags', '+faststart', tempOutput
    ];
    progress('encode',0,1);
    const rendered = await runMedia(ffmpegBinary(),args,signal);
    abortCheck(signal);
    if (rendered.code !== 0 || !existsSync(tempOutput)) {
      throw new Error(`ffmpeg export failed: ${text(rendered.stderr, 'unknown ffmpeg error')}`);
    }
    const mediaProbe = probeRenderedMedia(tempOutput, options);
    abortCheck(signal);
    try { renameSync(tempOutput, finalPath); } catch (error) { if (error.code !== 'EXDEV') throw error; copyFileSync(tempOutput, finalPath); }
    const contentHash = await hashFile(finalPath);
    const byteSize = statSync(finalPath).size;
    const receipt = {
      schema_version: EXPORT_SCHEMA_VERSION,
      export_id: exportId,
      video_job_id: jobId,
      source_revision_id: job.source_revision_id,
      renderer: RENDERER_VERSION,
      renderer_binary: ffmpegBinary(),
      verifier_binary: ffprobeBinary(),
      media_probe: mediaProbe,
      fingerprint,
      visual_bible_hash: visualBibleHash(job.blueprint),
      scene_count: scenes.length,
      duration_seconds: options.duration_seconds,
      fps: options.fps,
      dimensions: { width: options.width, height: options.height },
      frame_source: 'deterministic_storyboard_fallback',
      motion: 'ken_burns_zoompan',
      captions: { format: 'mov_text', embedded: true, source: 'shot_narration' },
      chapters: { embedded:true,count:mediaProbe.chapters },
      voiceover: { status: narration.count===scenes.length?'tts_synthesized':narration.count?'tts_partial':tts?'tts_empty_narration':'tts_unavailable', audio_track:narration.count?'local_tts':'silent_fallback',espeak_version:tts?.version||null,scenes_synthesized:narration.count,scenes_total:scenes.length,narration_preserved_in_captions:true },
      provider_generation: false,
      provider_cost_usd: 0,
      retry_policy: 'idempotent_by_source_revision_blueprint_and_render_profile',
      content_hash: contentHash,
      byte_size: byteSize,
      generated_at: Date.now()
    };
    db.prepare(`UPDATE story_video_exports SET status='complete',output_path=?,content_hash=?,byte_size=?,actual_cost_usd=0,receipt_json=?,updated_at=? WHERE export_id=?`)
      .run(finalPath, receipt.content_hash, receipt.byte_size, JSON.stringify(receipt), Date.now(), exportId);
    log(db, {
      workspace_id: job.workspace_id,
      mode: 'video_engine',
      event_type: 'video.export.completed',
      payload: { export_id: exportId, job_id: jobId, fingerprint, content_hash: receipt.content_hash, byte_size: receipt.byte_size, provider_cost_usd: 0, media_verified: true }
    });
    progress('complete',1,1);
    return getStoryVideoExport(db, exportId);
  } catch (error) {
    rmSync(finalPath,{force:true});
    const failure = {
      schema_version: EXPORT_SCHEMA_VERSION,
      export_id: exportId,
      video_job_id: jobId,
      fingerprint,
      renderer: RENDERER_VERSION,
      error: text(error.message, 'video export failed'),
      provider_cost_usd: 0,
      failed_at: Date.now()
    };
    db.prepare(`UPDATE story_video_exports SET status='failed',receipt_json=?,updated_at=? WHERE export_id=?`)
      .run(JSON.stringify(failure), Date.now(), exportId);
    log(db, {
      workspace_id: job.workspace_id,
      mode: 'video_engine',
      event_type: 'video.export.failed',
      payload: { export_id: exportId, job_id: jobId, fingerprint, error: failure.error, provider_cost_usd: 0 }
    });
    throw error;
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

// Explicit review derivation: separate receipt/table/file, never a clean export row or release authority.
export const STORY_REVIEW_WATERMARK = 'Juss & Co | StoryEngine | Review Copy';
const REVIEW_COPY_VERSION = 'story-review-copy-v1';
const REVIEW_ID_PATTERN = /^video_review_[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const REVIEW_FILTER = "drawtext=font='DejaVu Sans':text='" + STORY_REVIEW_WATERMARK + "':fontcolor=white:fontsize='max(12,min(h*0.045,w/32))':x=(w-tw)/2:y=h-th-max(4\\,h*0.04):box=1:boxcolor=black@0.75:boxborderw=4";

function reviewCopyError(code, message) {
  return Object.assign(new Error(message), { code });
}

function ensureReviewCopySchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS story_video_review_copies (
      review_id TEXT PRIMARY KEY,
      source_export_id TEXT NOT NULL,
      workspace_id TEXT NOT NULL,
      source_content_hash TEXT NOT NULL,
      watermark_version TEXT NOT NULL,
      status TEXT NOT NULL,
      content_hash TEXT,
      byte_size INTEGER NOT NULL DEFAULT 0,
      receipt_json TEXT NOT NULL DEFAULT '{}',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      UNIQUE(source_export_id, source_content_hash, watermark_version)
    );
  `);
}

function reviewCopyRow(db, reviewId) {
  if (!REVIEW_ID_PATTERN.test(reviewId ?? '')) return null;
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='story_video_review_copies'").get()) return null;
  return db.prepare('SELECT * FROM story_video_review_copies WHERE review_id=?').get(reviewId) || null;
}

function hydrateReviewCopy(row, reused = false) {
  return row ? {
    review_id: row.review_id, source_export_id: row.source_export_id, workspace_id: row.workspace_id,
    source_content_hash: row.source_content_hash, status: row.status, content_hash: row.content_hash || null,
    byte_size: Number(row.byte_size || 0), review_only: true, release_ready: false,
    receipt: safeJson(row.receipt_json, {}), reused,
    download_url: row.status === 'complete' ? `/api/video-engine/review-copies/${encodeURIComponent(row.review_id)}/mp4` : null
  } : null;
}

export function getStoryVideoReviewCopy(db, reviewId) {
  return hydrateReviewCopy(reviewCopyRow(db, reviewId));
}

export async function getStoryVideoReviewCopyFile(db, reviewId) {
  const row = reviewCopyRow(db, reviewId);
  if (row?.status !== 'complete' || !SHA256_PATTERN.test(row.content_hash ?? '')) return null;
  const path = join(outputDirectory(), `${row.review_id}.mp4`);
  try {
    const info = lstatSync(path);
    if (!info.isFile() || info.size !== Number(row.byte_size) || info.size <= 0 || await hashFile(path) !== row.content_hash) return null;
  } catch { return null; }
  const receipt = safeJson(row.receipt_json, {});
  if (receipt.review_only !== true || receipt.release_ready !== false || receipt.watermark?.text !== STORY_REVIEW_WATERMARK ||
      receipt.content_hash !== row.content_hash || receipt.source_content_hash !== row.source_content_hash) return null;
  return { path, filename: `StoryEngine-Review-Copy-${row.review_id}.mp4`, review: hydrateReviewCopy(row) };
}

function verifiedReviewSource(db, sourceExportId, expectedHash) {
  if (typeof expectedHash !== 'string' || typeof sourceExportId !== 'string' || !SHA256_PATTERN.test(expectedHash) || !EXPORT_ID_PATTERN.test(sourceExportId)) {
    throw reviewCopyError('REVIEW_COPY_EXACT_SOURCE_REQUIRED', 'A completed clean export ID and exact source SHA-256 are required.');
  }
  ensureVideoExportSchema(db);
  const source = db.prepare('SELECT * FROM story_video_exports WHERE export_id=?').get(sourceExportId);
  if (!source) throw reviewCopyError('REVIEW_COPY_SOURCE_MISSING', 'Clean video export not found.');
  const path = completedExportPath(source);
  const receipt = safeJson(source.receipt_json, {});
  if (!path || source.content_hash !== expectedHash || receipt.content_hash !== expectedHash ||
      receipt.media_probe?.verified !== true || receipt.schema_version !== EXPORT_SCHEMA_VERSION ||
      receipt.renderer !== RENDERER_VERSION || receipt.export_id !== sourceExportId ||
      receipt.fingerprint !== source.fingerprint || receipt.video_job_id !== source.job_id ||
      receipt.review_only === true || receipt.watermark || receipt.provider_generation !== false ||
      Number(source.actual_cost_usd) !== 0 || receipt.provider_cost_usd !== 0) {
    throw reviewCopyError('REVIEW_COPY_SOURCE_UNVERIFIED', 'Clean export does not match the exact verified source receipt.');
  }
  const job = getStoryVideoJob(db, source.job_id);
  if (!job || job.workspace_id !== source.workspace_id || job.status !== 'validated' ||
      receipt.source_revision_id !== job.source_revision_id ||
      Number(job.estimated_cost_usd || 0) !== 0 || Number(job.actual_cost_usd || 0) !== 0) {
    throw reviewCopyError('REVIEW_COPY_SOURCE_STALE', 'Clean source is not bound to a currently validated zero-provider video job.');
  }
  const dimensions = receipt.dimensions || {};
  const options = { width: dimensions.width, height: dimensions.height, fps: receipt.fps,
    scene_count: receipt.scene_count, duration_seconds: receipt.duration_seconds };
  if (!Number.isInteger(options.width) || options.width < 320 || options.width > 1920 ||
      !Number.isInteger(options.height) || options.height < 180 || options.height > 1080 ||
      !Number.isInteger(options.fps) || options.fps < 12 || options.fps > 60 ||
      !Number.isInteger(options.scene_count) || options.scene_count < 1 || options.scene_count > 12 ||
      !Number.isInteger(options.duration_seconds) || options.duration_seconds < 5 || options.duration_seconds > 60 ||
      options.duration_seconds !== Number(source.duration_seconds) || options.scene_count !== Number(source.scene_count)) {
    throw reviewCopyError('REVIEW_COPY_SOURCE_UNVERIFIED', 'Clean source media profile is invalid.');
  }
  const tts = receipt.voiceover?.espeak_version ? { version: receipt.voiceover.espeak_version } : null;
  if (exportFingerprint(job, options, tts) !== source.fingerprint) {
    throw reviewCopyError('REVIEW_COPY_SOURCE_STALE', 'Clean source no longer matches the current validated blueprint.');
  }
  const gate = deriveShotContinuityGate(job.blueprint?.shots || []);
  if (gate.ready_for_render !== true) {
    throw reviewCopyError('SHOT_CONTINUITY_CONTRACT_BLOCKED', 'Shot Continuity Contract blocked review copy.');
  }
  return { source, path, options, receipt };
}

function probeReviewFrameCount(filePath) {
  const result = spawnSync(ffprobeBinary(), ['-v','error','-count_frames','-select_streams','v:0',
    '-show_entries','stream=nb_read_frames','-of','json',filePath], { encoding:'utf8' });
  if (result.error || result.status !== 0) throw reviewCopyError('REVIEW_COPY_MEDIA_UNVERIFIED','Review copy frame-count proof unavailable.');
  let frames;
  try { frames = Number(JSON.parse(result.stdout).streams?.[0]?.nb_read_frames); } catch { /* fail closed */ }
  if (!Number.isInteger(frames) || frames <= 0) throw reviewCopyError('REVIEW_COPY_MEDIA_UNVERIFIED','Review copy frame-count proof invalid.');
  return frames;
}

export async function renderStoryVideoReviewCopy(db, sourceExportId, input = {}) {
  // The hash and source ID are the only caller-controlled artifact selectors. Filter, paths and watermark are fixed.
  const expectedHash = input.expected_source_sha256;
  const clean = verifiedReviewSource(db, sourceExportId, expectedHash);
  if (await hashFile(clean.path) !== expectedHash) throw reviewCopyError('REVIEW_COPY_SOURCE_HASH_MISMATCH','Clean source bytes do not match the requested SHA-256.');
  abortCheck(input.signal);
  assertOpenSourceMediaToolingAvailable();
  ensureReviewCopySchema(db);
  const existing = db.prepare('SELECT * FROM story_video_review_copies WHERE source_export_id=? AND source_content_hash=? AND watermark_version=?')
    .get(sourceExportId,expectedHash,REVIEW_COPY_VERSION);
  if (existing) {
    const file = await getStoryVideoReviewCopyFile(db, existing.review_id);
    if (file && existing.workspace_id === clean.source.workspace_id) {
      const fresh=verifiedReviewSource(db,sourceExportId,expectedHash);
      if (fresh.path===clean.path && fresh.source.updated_at===clean.source.updated_at && await hashFile(fresh.path)===expectedHash) return hydrateReviewCopy(existing,true);
    }
    throw reviewCopyError('REVIEW_COPY_CONFLICT','An existing review copy is incomplete or its receipt is unverified; explicit repair is required.');
  }

  const reviewId = `video_review_${randomUUID()}`;
  const now = Date.now();
  try {
    db.prepare("INSERT INTO story_video_review_copies(review_id,source_export_id,workspace_id,source_content_hash,watermark_version,status,created_at,updated_at) VALUES(?,?,?,?,?,'rendering',?,?)")
      .run(reviewId,sourceExportId,clean.source.workspace_id,expectedHash,REVIEW_COPY_VERSION,now,now);
  } catch (error) {
    if (/UNIQUE constraint failed/i.test(String(error?.message))) throw reviewCopyError('REVIEW_COPY_CONFLICT','A review copy is already being prepared.');
    throw error;
  }
  let temp;
  try {
    // Snapshot only the verified clean bytes. Never re-encode or write into the clean source path.
    const directory=outputDirectory(); mkdirSync(directory,{recursive:true});
    temp=mkdtempSync(join(directory,'.review-copy-'));
    const snapshot=join(temp,'clean.mp4'), tempOutput=join(temp,'review.mp4');
    const finalPath=join(directory,`${reviewId}.mp4`);
    copyFileSync(clean.path,snapshot);
    if (await hashFile(snapshot) !== expectedHash) throw reviewCopyError('REVIEW_COPY_SOURCE_HASH_MISMATCH','Clean source changed while creating the verified snapshot.');
    const sourceProbe=probeRenderedMedia(snapshot,clean.options);
    const sourceFrames=probeReviewFrameCount(snapshot);
    if (sourceFrames !== clean.options.duration_seconds*clean.options.fps) throw reviewCopyError('REVIEW_COPY_MEDIA_UNVERIFIED','Clean frame count differs from the verified source profile.');
    const result=await runMedia(ffmpegBinary(),['-hide_banner','-nostdin','-loglevel','error','-i',snapshot,
      '-map','0:v:0','-map','0:a:0','-map','0:s:0','-map_chapters','0','-map_metadata','0',
      '-vf',REVIEW_FILTER,'-c:v','libx264','-preset','veryfast','-crf','18','-pix_fmt','yuv420p',
      '-c:a','copy','-c:s','copy','-fps_mode','passthrough','-movflags','+faststart',tempOutput],input.signal);
    abortCheck(input.signal);
    if (result.code !== 0 || !existsSync(tempOutput)) throw reviewCopyError('REVIEW_COPY_MEDIA_UNVERIFIED','FFmpeg watermark burn-in failed; no review copy was published.');
    const mediaProbe=probeRenderedMedia(tempOutput,clean.options);
    const outputFrames=probeReviewFrameCount(tempOutput);
    if (outputFrames !== sourceFrames || mediaProbe.chapters !== sourceProbe.chapters ||
      JSON.stringify(mediaProbe.streams.filter(s=>s.codec_type!=='data')) !== JSON.stringify(sourceProbe.streams.filter(s=>s.codec_type!=='data'))) {
      throw reviewCopyError('REVIEW_COPY_MEDIA_UNVERIFIED','Review copy did not preserve verified frame count and streams.');
    }
    const contentHash=await hashFile(tempOutput), byteSize=statSync(tempOutput).size;
    if (contentHash===expectedHash || byteSize<=0) throw reviewCopyError('REVIEW_COPY_MEDIA_UNVERIFIED','Review copy must be a distinct rendered video.');
    const fresh=verifiedReviewSource(db,sourceExportId,expectedHash);
    if (fresh.path!==clean.path || fresh.source.workspace_id!==clean.source.workspace_id ||
        fresh.source.updated_at!==clean.source.updated_at || await hashFile(fresh.path)!==expectedHash) {
      throw reviewCopyError('REVIEW_COPY_SOURCE_HASH_MISMATCH','Clean source changed during review render.');
    }
    abortCheck(input.signal);
    // Atomic no-overwrite publication. The DB marks complete only after the distinct file exists.
    linkSync(tempOutput,finalPath);
    const receipt={ schema_version:REVIEW_COPY_VERSION,review_id:reviewId,source_export_id:sourceExportId,
      source_content_hash:expectedHash,content_hash:contentHash,byte_size:byteSize,media_probe:mediaProbe,
      watermark:{text:STORY_REVIEW_WATERMARK,method:'ffmpeg_drawtext_burn_in',frame_count_preserved:outputFrames,temporal_enable:false},
      clean_source_unchanged:true,source_verified_at:Date.now(),review_only:true,release_ready:false,provider_generation:false,provider_cost_usd:0 };
    db.transaction(()=>{
      const completed=db.prepare("UPDATE story_video_review_copies SET status='complete',content_hash=?,byte_size=?,receipt_json=?,updated_at=? WHERE review_id=? AND status='rendering'")
        .run(contentHash,byteSize,JSON.stringify(receipt),Date.now(),reviewId);
      if (Number(completed.changes)!==1) throw reviewCopyError('REVIEW_COPY_CONFLICT','Review copy claim was superseded.');
      log(db,{workspace_id:clean.source.workspace_id,mode:'video_engine',event_type:'video.review_copy.completed',
        payload:{review_id:reviewId,source_export_id:sourceExportId,source_content_hash:expectedHash,content_hash:contentHash,review_only:true,release_ready:false}});
    })();
    return getStoryVideoReviewCopy(db,reviewId);
  } catch(error) {
    // Preserve any unexpected final file for reconciliation instead of deleting/overwriting an asset.
    db.prepare("UPDATE story_video_review_copies SET status='failed',receipt_json=?,updated_at=? WHERE review_id=? AND status='rendering'")
      .run(JSON.stringify({schema_version:REVIEW_COPY_VERSION,review_only:true,release_ready:false,error_code:error.code||'REVIEW_COPY_FAILED'}),Date.now(),reviewId);
    throw error;
  } finally { if (temp) rmSync(temp,{recursive:true,force:true}); }
}

export const __testing = {
  deterministicFramePpm, captionsFor, srtTimestamp, normalizedScenes,
  buildChaptersFile, estimateEspeakSpeed, exportFingerprint, visualBibleHash,
  parseHexColor, clampInt, hash, hashFile, safeJson, text, guardedOutputPath
};
