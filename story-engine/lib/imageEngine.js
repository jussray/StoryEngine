// lib/imageEngine.js
// Durable image generation for StoryEngine: book covers and story images in
// the canon visual styles, generated through Replicate under the founder
// build laws (2026-11-20):
//   1. Durable async jobs — the job row, provider prediction id, retry state,
//      and completion receipt persist in SQLite; a restart never silently
//      loses work, and in-flight jobs resume by polling, never by respawning.
//   2. Claim the job once before submitting to Replicate. An uncertain
//      create outcome is not retried automatically. A persisted prediction
//      id is the only handle used for subsequent polling.
//   3. Save files immediately — provider output URLs expire in ~1 hour, so a
//      succeeded prediction is copied onto durable owned storage (var/
//      image-generations) and hash-verified before the job reports success.
//   4. Validation stays independent — a cover is never required by book
//      release validation; this engine only records and serves images, and
//      the serving route verifies workspace ownership before streaming.
// Provider access is env-gated: without REPLICATE_API_TOKEN the engine fails
// closed with a named state (provider_unconfigured) and never fakes success.

import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, join, resolve, sep } from 'node:path';
import { ensureArtifactSchema } from './artifactValidation.js';
import { log } from '../models/eventModel.js';
import { VIDEO_VISUAL_STYLES } from './visualStyleCatalog.js';
import { getProjectMemory } from './projectMemory.js';

export const IMAGE_PURPOSES = Object.freeze(['book_cover', 'story_image']);
export const IMAGE_ASPECT_RATIOS = Object.freeze(['2:3', '3:2', '1:1', '16:9', '9:16']);
export const IMAGE_JOB_STATUSES = Object.freeze([
  'queued', 'submitting', 'submission_reconciliation_required', 'processing', 'copy_failed', 'submit_failed',
  'provider_unconfigured', 'succeeded', 'failed'
]);

const SUBMIT_TIMEOUT_MS = 30_000;
const STALE_RESERVATION_MS = 120_000;
const MAX_PROVIDER_OUTPUT_BYTES = 25 * 1024 * 1024;

const MODEL_RATES_USD = Object.freeze({
  'black-forest-labs/flux-schnell': 0.003,
  'black-forest-labs/flux-dev': 0.025,
  'black-forest-labs/flux-pro': 0.055
});

export const IMAGE_ENGINE_OPTIONS = Object.freeze({
  provider: 'replicate',
  purposes: IMAGE_PURPOSES,
  aspect_ratios: IMAGE_ASPECT_RATIOS,
  visual_styles: VIDEO_VISUAL_STYLES,
  default_model: process.env.REPLICATE_IMAGE_MODEL || 'black-forest-labs/flux-schnell',
  model_rates_usd: MODEL_RATES_USD,
  storage: 'var/image-generations (override with L99_IMAGE_OUTPUT_DIR)',
  laws: ['durable_async_jobs', 'atomic_submission_reservation_no_automatic_resubmit', 'prediction_id_persisted_before_polling', 'immediate_verified_durable_copy', 'cover_never_gates_book_release']
});

function text(value, fallback = '') {
  const out = String(value ?? '').trim();
  return out || fallback;
}

function safeJson(value, fallback) {
  try { return JSON.parse(value); } catch { return fallback; }
}

// The bearer token must only ever travel to Replicate's own API host. An
// env override pointing elsewhere is untrusted config, not a feature:
// fail closed (no fetch at all) instead of leaking the token.
export function trustedProviderApiBase(raw = process.env.REPLICATE_API_BASE) {
  const value = text(raw, 'https://api.replicate.com').replace(/\/+$/, '');
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && url.hostname === 'api.replicate.com' && !url.username && !url.password && !url.search && !url.hash) return url.origin;
  } catch { /* fall through */ }
  return null;
}

function providerConfig() {
  return {
    token: process.env.REPLICATE_API_TOKEN || '',
    model: process.env.REPLICATE_IMAGE_MODEL || 'black-forest-labs/flux-schnell',
    apiBase: trustedProviderApiBase()
  };
}

export function imageStorageDir() {
  return resolve(process.env.L99_IMAGE_OUTPUT_DIR || join(process.cwd(), 'var', 'image-generations'));
}

export function ensureImageEngineSchema(db) {
  ensureArtifactSchema(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS story_image_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      job_id TEXT NOT NULL UNIQUE,
      workspace_id TEXT NOT NULL,
      purpose TEXT NOT NULL DEFAULT 'book_cover',
      visual_style TEXT NOT NULL DEFAULT 'soft_cinematic_bookish',
      prompt TEXT NOT NULL,
      negative_prompt TEXT NOT NULL DEFAULT '',
      aspect_ratio TEXT NOT NULL DEFAULT '2:3',
      provider TEXT NOT NULL DEFAULT 'replicate',
      provider_model TEXT NOT NULL,
      provider_prediction_id TEXT,
      fingerprint TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL DEFAULT 'queued',
      attempt_count INTEGER NOT NULL DEFAULT 0,
      submission_contract INTEGER NOT NULL DEFAULT 0,
      max_cost_usd REAL NOT NULL DEFAULT 0,
      estimated_cost_usd REAL NOT NULL DEFAULT 0,
      actual_cost_usd REAL,
      artifact_id TEXT,
      storage_path TEXT,
      content_hash TEXT,
      provider_output_url TEXT,
      error_json TEXT NOT NULL DEFAULT '{}',
      receipt_json TEXT NOT NULL DEFAULT '{}',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_story_image_jobs_workspace ON story_image_jobs(workspace_id,created_at);
    CREATE INDEX IF NOT EXISTS idx_story_image_jobs_status ON story_image_jobs(status,created_at);
  `);
  // Legacy code did not persist anything before a provider create. Even an
  // old row that still says 'queued' might already have caused a charge.
  if (!db.prepare('PRAGMA table_info(story_image_jobs)').all().some(column => column.name === 'submission_contract')) {
    try { db.exec('ALTER TABLE story_image_jobs ADD COLUMN submission_contract INTEGER NOT NULL DEFAULT 0'); }
    catch (error) {
      // A concurrent schema initializer may have added it during startup.
      if (!db.prepare('PRAGMA table_info(story_image_jobs)').all().some(column => column.name === 'submission_contract')) throw error;
    }
  }
}

export function imageFingerprint({
  workspace_id, purpose, visual_style, prompt, negative_prompt,
  provider_model, aspect_ratio, project_memory_hash
}) {
  return createHash('sha256')
    .update(JSON.stringify([
      workspace_id, purpose, visual_style, prompt, negative_prompt,
      provider_model, aspect_ratio, project_memory_hash || null
    ]))
    .digest('hex');
}

function projectMemoryPromptContext(projectMemory) {
  const snapshot = projectMemory?.snapshot || {};
  const entities = snapshot.entities || {};
  const cues = [];

  for (const character of (entities.characters || []).slice(0, 6)) {
    const traits = Array.isArray(character.traits)
      ? character.traits.map(item => text(item)).filter(Boolean).slice(0, 8)
      : [];
    const appearance = text(
      character.data?.appearance ||
      character.data?.description ||
      character.data?.visual_description
    );
    const details = [
      traits.length ? `traits: ${traits.join(', ')}` : '',
      appearance ? `appearance: ${appearance}` : ''
    ].filter(Boolean).join(' — ');
    cues.push(`Character: ${text(character.name, character.char_id)}${character.role ? ` (${character.role})` : ''}${details ? ` — ${details}` : ''}`);
  }
  for (const location of (entities.locations || []).slice(0, 4)) {
    cues.push(`Location: ${text(location.name, location.loc_id)}${location.description ? ` — ${location.description}` : ''}`);
  }
  for (const lore of (entities.lore || []).filter(item => Number(item.canonical || 0) === 1).slice(0, 5)) {
    cues.push(`Canon: ${text(lore.title, lore.category)}${lore.content ? ` — ${lore.content}` : ''}`);
  }

  const anchors = snapshot.canon?.anchors || {};
  for (const [anchorType, values] of Object.entries(anchors)) {
    for (const [key, anchor] of Object.entries(values || {})) {
      if (!anchor?.value) continue;
      cues.push(`Canon ${anchorType} ${key}: ${anchor.value}`);
      if (cues.length >= 18) break;
    }
    if (cues.length >= 18) break;
  }

  if (!cues.length) return '';
  return `Project memory constraints: ${cues.join(' | ')}`.slice(0, 1400);
}

export function buildImagePrompt(db, input = {}) {
  const workspaceId = text(input.workspace_id);
  if (!workspaceId) throw new Error('workspace_id is required.');
  const story = db.prepare('SELECT * FROM stories WHERE workspace_id=?').get(workspaceId);
  if (!story) throw new Error('Workspace not found.');
  const purpose = text(input.purpose, 'book_cover');
  if (!IMAGE_PURPOSES.includes(purpose)) throw new Error('Unsupported image purpose.');
  const visualStyle = text(input.visual_style, 'soft_cinematic_bookish');
  const style = VIDEO_VISUAL_STYLES[visualStyle];
  if (!style && visualStyle !== 'custom') throw new Error('Unsupported visual style.');
  const aspectRatio = text(input.aspect_ratio, purpose === 'book_cover' ? '2:3' : '16:9');
  if (!IMAGE_ASPECT_RATIOS.includes(aspectRatio)) throw new Error('Unsupported aspect ratio.');

  const projectMemory = getProjectMemory(db, workspaceId);
  const subject = text(input.prompt) || (purpose === 'book_cover'
    ? `Book cover art for "${story.title}"${story.genre ? `, a ${story.genre} book` : ''}. ${story.pitch || ''} Cover composition with clean negative space at the top for the title, no text, no letters, no watermark.`
    : `A scene from "${story.title}". ${story.pitch || ''}`);
  if (subject.length > 4000) throw Object.assign(new Error('Image prompt is too long (max 4000 characters).'), { code: 'IMAGE_PROMPT_TOO_LONG' });
  if (text(input.negative_prompt).length > 1000) throw Object.assign(new Error('Image negative prompt is too long (max 1000 characters).'), { code: 'IMAGE_PROMPT_TOO_LONG' });
  const memoryContext = projectMemoryPromptContext(projectMemory);
  const styled = style
    ? `${subject} Style: ${style.language}. Palette: ${style.palette}.`
    : subject;
  const prompt = memoryContext ? `${styled} ${memoryContext}` : styled;
  const negative = [...(style?.negative || []), text(input.negative_prompt)].filter(Boolean).join(', ');
  return {
    workspace_id: workspaceId,
    story,
    purpose,
    visual_style: visualStyle,
    style_contract: style || null,
    aspect_ratio: aspectRatio,
    prompt,
    negative_prompt: negative,
    project_memory: {
      version: projectMemory.version,
      memory_hash: projectMemory.memory_hash
    }
  };
}

function hydrate(row) {
  if (!row) return null;
  const { submission_contract: internalContract, ...visible } = row;
  let receipt = safeJson(row.receipt_json, {});
  // Legacy completion receipts copied a model estimate into the actual field.
  // Preserve stored evidence but don't present it to callers as a bill.
  if (row.actual_cost_usd !== null) {
    receipt = { ...receipt, cost_basis: 'model_rate_estimate',
      estimated_cost_usd: row.estimated_cost_usd,
      cost_note: 'Actual spend is not verified without an independent provider billing record.' };
  }
  return { ...visible, actual_cost_usd: null, receipt_json: JSON.stringify(receipt),
    error: safeJson(row.error_json, {}), receipt };
}

export function createImageGenerationJob(db, input = {}) {
  ensureImageEngineSchema(db);
  const built = buildImagePrompt(db, input);
  const { model } = providerConfig();
  const providerModel = text(input.provider_model, model);
  if (!Object.hasOwn(MODEL_RATES_USD, providerModel)) {
    throw Object.assign(new Error('Unsupported image provider model.'), { code: 'IMAGE_MODEL_UNSUPPORTED' });
  }
  const estimated = MODEL_RATES_USD[providerModel];
  const maxCost = Number(input.max_cost_usd ?? 0);
  if (!Number.isFinite(maxCost) || maxCost < 0) {
    throw Object.assign(new Error('The image cost cap must be a non-negative finite number.'), { code: 'IMAGE_COST_CAP_INVALID' });
  }
  if (maxCost > 0 && estimated > maxCost) {
    throw Object.assign(new Error(`Estimated cost $${estimated} exceeds the job cap of $${maxCost}.`), { code: 'IMAGE_COST_CAP_EXCEEDED' });
  }
  const fingerprint = imageFingerprint({
    workspace_id: built.workspace_id, purpose: built.purpose, visual_style: built.visual_style,
    prompt: built.prompt, negative_prompt: built.negative_prompt,
    provider_model: providerModel, aspect_ratio: built.aspect_ratio,
    project_memory_hash: built.project_memory.memory_hash
  });
  const existing = db.prepare('SELECT * FROM story_image_jobs WHERE fingerprint=?').get(fingerprint);
  if (existing) {
    log(db, { workspace_id: built.workspace_id, mode: 'image_engine', event_type: 'image.job.reused', payload: { job_id: existing.job_id, fingerprint, purpose: built.purpose, visual_style: built.visual_style } });
    return { ...hydrate(existing), reused: true };
  }
  const jobId = `image_job_${randomUUID()}`;
  const now = Date.now();
  const initialReceipt = JSON.stringify({ project_memory: built.project_memory });
  const insert = db.prepare(`INSERT INTO story_image_jobs (job_id,workspace_id,purpose,visual_style,prompt,negative_prompt,aspect_ratio,provider,provider_model,provider_prediction_id,fingerprint,status,attempt_count,submission_contract,max_cost_usd,estimated_cost_usd,actual_cost_usd,artifact_id,storage_path,content_hash,provider_output_url,error_json,receipt_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,NULL,?,'queued',0,1,?,?,NULL,NULL,NULL,NULL,NULL,'{}',?,?,?) ON CONFLICT(fingerprint) DO NOTHING`)
    .run(jobId, built.workspace_id, built.purpose, built.visual_style, built.prompt, built.negative_prompt, built.aspect_ratio, 'replicate', providerModel, fingerprint, maxCost, estimated, initialReceipt, now, now);
  if (!insert.changes) return { ...hydrate(db.prepare('SELECT * FROM story_image_jobs WHERE fingerprint=?').get(fingerprint)), reused: true };
  log(db, { workspace_id: built.workspace_id, mode: 'image_engine', event_type: 'image.job.created', payload: { job_id: jobId, fingerprint, purpose: built.purpose, visual_style: built.visual_style, provider_model: providerModel, estimated_cost_usd: estimated } });
  return { ...getImageGenerationJob(db, jobId), reused: false };
}

export function getImageGenerationJob(db, jobId) {
  ensureImageEngineSchema(db);
  reconcileUncertainReservations(db, jobId);
  return hydrate(db.prepare('SELECT * FROM story_image_jobs WHERE job_id=?').get(jobId));
}

function reconcileUncertainReservations(db, jobId = null, workspaceId = null) {
  const now = Date.now();
  const error = JSON.stringify({ code: 'REPLICATE_RECONCILIATION_REQUIRED',
    message: 'Submission outcome is unknown. Check provider prediction and billing records before any retry.' });
  db.prepare(`UPDATE story_image_jobs SET status='submission_reconciliation_required',error_json=?,updated_at=?
    WHERE (? IS NULL OR job_id=?) AND (? IS NULL OR workspace_id=?) AND provider_prediction_id IS NULL
      AND ((submission_contract=0 AND status IN ('queued','processing','provider_unconfigured','submit_failed'))
        OR (status='submitting' AND updated_at<=?))`)
    .run(error,now,jobId,jobId,workspaceId,workspaceId,now-STALE_RESERVATION_MS);
}

export function listImageGenerationJobs(db, workspaceId, limit = 50) {
  ensureImageEngineSchema(db);
  reconcileUncertainReservations(db, null, workspaceId);
  return db.prepare('SELECT * FROM story_image_jobs WHERE workspace_id=? ORDER BY created_at DESC LIMIT ?')
    .all(workspaceId, Math.max(1, Math.min(200, Number(limit) || 50))).map(hydrate);
}

export function getWorkspaceCover(db, workspaceId) {
  ensureImageEngineSchema(db);
  const row = db.prepare(`SELECT * FROM story_image_jobs WHERE workspace_id=? AND purpose='book_cover' AND status='succeeded' ORDER BY created_at DESC LIMIT 1`).get(workspaceId);
  return hydrate(row);
}

// Jobs a restart must pick back up: a prediction exists and the outcome is
// not final. Resuming means polling the SAME prediction — never a new one.
export function listResumableImageJobs(db) {
  ensureImageEngineSchema(db);
  return db.prepare(`SELECT * FROM story_image_jobs WHERE provider_prediction_id IS NOT NULL AND status IN ('processing','copy_failed') ORDER BY created_at ASC`)
    .all().map(hydrate);
}

async function providerFetch(deps, url, options) {
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== 'function') throw new Error('No fetch implementation available for the image provider.');
  return fetchImpl(url, options);
}

export async function submitImageGenerationJob(db, jobId, deps = {}) {
  ensureImageEngineSchema(db);
  const job = getImageGenerationJob(db, jobId);
  if (!job) throw new Error('Image job not found.');
  if (job.status === 'succeeded' || job.status === 'failed') return job;
  // Law 2: a persisted prediction id means the paid request already exists.
  // Any later submit is a resume (poll), never a second prediction.
  if (job.provider_prediction_id) return pollImageGenerationJob(db, jobId, deps);
  if (!['queued','provider_unconfigured'].includes(job.status)) return job;
  if (!Object.hasOwn(MODEL_RATES_USD, job.provider_model) ||
      (job.max_cost_usd > 0 && MODEL_RATES_USD[job.provider_model] > job.max_cost_usd)) {
    throw Object.assign(new Error('The current model rate is not approved by the job budget.'), { code: 'IMAGE_COST_CAP_EXCEEDED' });
  }

  const { token, apiBase } = providerConfig();
  if (!token || !apiBase) {
    db.prepare(`UPDATE story_image_jobs SET status='provider_unconfigured',error_json=?,updated_at=? WHERE job_id=? AND submission_contract=1 AND provider_prediction_id IS NULL AND status IN ('queued','provider_unconfigured')`)
      .run(JSON.stringify({ code: 'REPLICATE_NOT_CONFIGURED', message: !apiBase ? 'REPLICATE_API_BASE is outside the trusted Replicate API boundary; no provider request was made.' : 'REPLICATE_API_TOKEN is not set; image generation is unconfigured and no provider request was made.' }), Date.now(), jobId);
    log(db, { workspace_id: job.workspace_id, mode: 'image_engine', event_type: 'image.job.provider_unconfigured', payload: { job_id: jobId } });
    return getImageGenerationJob(db, jobId);
  }

  const claim = db.prepare(`UPDATE story_image_jobs SET status='submitting',attempt_count=attempt_count+1,error_json='{}',updated_at=?
    WHERE job_id=? AND submission_contract=1 AND provider_prediction_id IS NULL AND status IN ('queued','provider_unconfigured')`)
    .run(Date.now(),jobId);
  if (!claim.changes) return getImageGenerationJob(db,jobId);

  let prediction;
  try {
    const response = await providerFetch(deps, `${apiBase}/v1/models/${job.provider_model}/predictions`, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(SUBMIT_TIMEOUT_MS),
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        input: {
          prompt: job.prompt,
          ...(job.negative_prompt ? { negative_prompt: job.negative_prompt } : {}),
          aspect_ratio: job.aspect_ratio,
          output_format: 'png',
          num_outputs: 1
        }
      })
    });
    if (!response.ok) throw new Error(`Replicate prediction create failed with HTTP ${response.status}.`);
    prediction = await response.json();
    if (typeof prediction?.id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(prediction.id)) throw new Error('Replicate prediction create returned no valid prediction id.');
  } catch (error) {
    // A lost response, HTTP failure, or invalid id cannot prove non-acceptance.
    // The reservation is never released for an automatic second provider POST.
    db.prepare(`UPDATE story_image_jobs SET status='submission_reconciliation_required',error_json=?,updated_at=?
      WHERE job_id=? AND status='submitting' AND provider_prediction_id IS NULL`)
      .run(JSON.stringify({ code: 'REPLICATE_RECONCILIATION_REQUIRED', message: 'Submission outcome is unknown. Check provider prediction and billing records before any retry.' }), Date.now(), jobId);
    log(db, { workspace_id: job.workspace_id, mode: 'image_engine', event_type: 'image.job.reconciliation_required', payload: { job_id: jobId } });
    return getImageGenerationJob(db, jobId);
  }

  // A valid late response may resolve its own reservation after a stale read.
  db.prepare(`UPDATE story_image_jobs SET provider_prediction_id=?,status='processing',error_json='{}',updated_at=?
    WHERE job_id=? AND submission_contract=1 AND provider_prediction_id IS NULL AND status IN ('submitting','submission_reconciliation_required')`)
    .run(prediction.id, Date.now(), jobId);
  log(db, { workspace_id: job.workspace_id, mode: 'image_engine', event_type: 'image.job.submitted', payload: { job_id: jobId, provider_prediction_id: prediction.id, provider_model: job.provider_model } });
  return getImageGenerationJob(db, jobId);
}

function imageFormat(bytes) {
  if (bytes.length > 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return { ext: 'png', content_type: 'image/png' };
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return { ext: 'jpg', content_type: 'image/jpeg' };
  if (bytes.length > 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return { ext: 'webp', content_type: 'image/webp' };
  return null;
}

function assertProviderOutputUrl(outputUrl) {
  let url;
  try { url = new URL(outputUrl); } catch { throw new Error('Provider output URL is invalid.'); }
  // Provider output is untrusted input: HTTPS Replicate delivery hosts only,
  // never arbitrary/internal URLs (SSRF guard), no embedded credentials.
  if (url.protocol !== 'https:' || url.username || url.password ||
      !(url.hostname === 'replicate.delivery' || url.hostname.endsWith('.replicate.delivery'))) {
    throw new Error('Provider output URL is outside the trusted Replicate delivery boundary.');
  }
  return url.href;
}

async function copyProviderOutput(db, job, outputUrl, deps) {
  const trustedUrl = assertProviderOutputUrl(outputUrl);
  const response = await providerFetch(deps, trustedUrl, { redirect: 'error', signal: AbortSignal.timeout(SUBMIT_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`Provider output download failed with HTTP ${response.status}.`);
  if (Number(response.headers?.get?.('content-length') || 0) > MAX_PROVIDER_OUTPUT_BYTES) {
    throw new Error('Provider output exceeds the maximum image size.');
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > MAX_PROVIDER_OUTPUT_BYTES) throw new Error('Provider output exceeds the maximum image size.');
  const format = imageFormat(bytes);
  if (!bytes.length || !format) throw new Error('Provider output was empty or not a recognized image (png/jpeg/webp).');
  const dir = imageStorageDir();
  mkdirSync(dir, { recursive: true });
  const filename = `${job.job_id}.${format.ext}`;
  const path = join(dir, filename);
  const contentHash = createHash('sha256').update(bytes).digest('hex');
  // Atomic publish: unique temp file, hash-verify the bytes actually on
  // disk, then rename — a concurrent poll or a crash never leaves a torn
  // file at the served path.
  const tempPath = join(dir, `${job.job_id}.${randomUUID()}.tmp`);
  try {
    writeFileSync(tempPath, bytes);
    const onDiskHash = createHash('sha256').update(readFileSync(tempPath)).digest('hex');
    if (onDiskHash !== contentHash || statSync(tempPath).size !== bytes.length) {
      throw new Error('Durable copy verification failed: on-disk hash mismatch after write.');
    }
    renameSync(tempPath, path);
  } catch (error) {
    try { unlinkSync(tempPath); } catch { /* best effort */ }
    throw error;
  }
  return { path, filename, content_hash: contentHash, byte_size: bytes.length, ...format };
}

export async function pollImageGenerationJob(db, jobId, deps = {}) {
  ensureImageEngineSchema(db);
  const job = getImageGenerationJob(db, jobId);
  if (!job) throw new Error('Image job not found.');
  if (!job.provider_prediction_id || job.status === 'succeeded' || job.status === 'failed') return job;
  const { token, apiBase } = providerConfig();
  if (!token || !apiBase) return job;

  let prediction;
  try {
    const response = await providerFetch(deps, `${apiBase}/v1/predictions/${job.provider_prediction_id}`, {
      redirect: 'error',
      signal: AbortSignal.timeout(SUBMIT_TIMEOUT_MS),
      headers: { Authorization: `Bearer ${token}` }
    });
    if (!response.ok) throw new Error(`Replicate prediction read failed with HTTP ${response.status}.`);
    prediction = await response.json();
  } catch (error) {
    // A failed read proves nothing about the prediction: leave the job in
    // its durable in-flight state for the next poll. Never respawn.
    log(db, { workspace_id: job.workspace_id, mode: 'image_engine', event_type: 'image.job.poll_unreachable', payload: { job_id: jobId, error: error.message } });
    return job;
  }

  if (prediction.status === 'failed' || prediction.status === 'canceled') {
    db.prepare(`UPDATE story_image_jobs SET status='failed',error_json=?,updated_at=? WHERE job_id=?`)
      .run(JSON.stringify({ code: 'REPLICATE_PREDICTION_FAILED', message: String(prediction.error || prediction.status) }), Date.now(), jobId);
    log(db, { workspace_id: job.workspace_id, mode: 'image_engine', event_type: 'image.job.failed', payload: { job_id: jobId, provider_prediction_id: job.provider_prediction_id } });
    return getImageGenerationJob(db, jobId);
  }

  if (prediction.status !== 'succeeded') {
    db.prepare(`UPDATE story_image_jobs SET status='processing',updated_at=? WHERE job_id=?`).run(Date.now(), jobId);
    return getImageGenerationJob(db, jobId);
  }

  // Law 3: copy + verify onto durable owned storage BEFORE reporting success.
  const outputUrl = Array.isArray(prediction.output) ? prediction.output[0] : prediction.output;
  if (!outputUrl) {
    db.prepare(`UPDATE story_image_jobs SET status='failed',error_json=?,updated_at=? WHERE job_id=?`)
      .run(JSON.stringify({ code: 'REPLICATE_NO_OUTPUT', message: 'Prediction succeeded without an output URL.' }), Date.now(), jobId);
    return getImageGenerationJob(db, jobId);
  }
  let stored;
  try {
    stored = await copyProviderOutput(db, { ...job, provider_output_url: outputUrl }, outputUrl, deps);
  } catch (error) {
    db.prepare(`UPDATE story_image_jobs SET status='copy_failed',provider_output_url=?,error_json=?,updated_at=? WHERE job_id=?`)
      .run(outputUrl, JSON.stringify({ code: 'IMAGE_COPY_FAILED', message: error.message }), Date.now(), jobId);
    log(db, { workspace_id: job.workspace_id, mode: 'image_engine', event_type: 'image.job.copy_failed', payload: { job_id: jobId, error: error.message } });
    return getImageGenerationJob(db, jobId);
  }

  const artifactId = `artifact_${randomUUID()}`;
  const now = Date.now();
  const receipt = {
    ...safeJson(job.receipt_json, {}),
    provider: 'replicate',
    provider_model: job.provider_model,
    provider_prediction_id: job.provider_prediction_id,
    provider_output_url: outputUrl,
    storage_path: stored.path,
    filename: stored.filename,
    content_hash: stored.content_hash,
    byte_size: stored.byte_size,
    format: stored.ext,
    cost_basis: 'model_rate_estimate',
    estimated_cost_usd: job.estimated_cost_usd,
    cost_note: 'Actual spend is not verified without an independent provider billing record.',
    completed_at: now
  };
  let wonCompletion = false;
  db.transaction(() => {
    // Atomic completion claim: concurrent polls of the same prediction may
    // both download, but exactly one transitions the job and records the
    // artifact — never duplicate artifacts/receipts for one paid image.
    const claim = db.prepare(`UPDATE story_image_jobs SET status='succeeded',artifact_id=?,storage_path=?,content_hash=?,provider_output_url=?,actual_cost_usd=NULL,receipt_json=?,error_json='{}',updated_at=? WHERE job_id=? AND status IN ('processing','copy_failed')`)
      .run(artifactId, stored.path, stored.content_hash, outputUrl, JSON.stringify(receipt), now, jobId);
    if (!claim.changes) return;
    wonCompletion = true;
    db.prepare(`INSERT INTO story_artifacts (artifact_id,run_id,workspace_id,kind,title,status,content_hash,html,metadata_json,validation_json,created_at,updated_at) VALUES (?,?,?,'generated_image',?,'generated',?,'',?,'{}',?,?)`)
      .run(artifactId, jobId, job.workspace_id, job.purpose === 'book_cover' ? 'Book cover image' : 'Story image', stored.content_hash, JSON.stringify({ image_job_id: jobId, ...receipt }), now, now);
  })();
  if (!wonCompletion) return getImageGenerationJob(db, jobId);
  log(db, { workspace_id: job.workspace_id, mode: 'image_engine', event_type: 'image.job.succeeded', payload: { job_id: jobId, artifact_id: artifactId, content_hash: stored.content_hash, byte_size: stored.byte_size, purpose: job.purpose, visual_style: job.visual_style } });
  return getImageGenerationJob(db, jobId);
}

export function getImageGenerationFile(db, jobId) {
  const job = getImageGenerationJob(db, jobId);
  if (!job || job.status !== 'succeeded' || !job.storage_path) return null;
  const resolved = resolve(job.storage_path);
  const allowed = resolve(imageStorageDir());
  if (resolved !== allowed && !resolved.startsWith(allowed + sep)) return null;
  if (!existsSync(resolved)) return null;
  const ext = resolved.split('.').pop();
  const contentType = ext === 'jpg' ? 'image/jpeg' : ext === 'webp' ? 'image/webp' : 'image/png';
  return { job, path: resolved, filename: basename(resolved), content_type: contentType };
}

const DELETABLE_STATUSES = Object.freeze(['queued', 'provider_unconfigured', 'submit_failed', 'succeeded', 'failed']);

function unlinkStoredImage(storagePath) {
  if (!storagePath) return;
  const resolved = resolve(storagePath);
  const allowed = resolve(imageStorageDir());
  if (resolved !== allowed && !resolved.startsWith(allowed + sep)) return; // traversal guard
  try { unlinkSync(resolved); } catch { /* best effort */ }
}

// Retention: terminal jobs can be deleted with their stored bytes. In-flight
// or uncertain (paid/possibly-paid) jobs refuse — deleting the only resume
// handle would orphan a provider prediction.
export function deleteImageGenerationJob(db, jobId) {
  ensureImageEngineSchema(db);
  const row = db.prepare('SELECT * FROM story_image_jobs WHERE job_id=?').get(jobId);
  if (!row) return null;
  if (!DELETABLE_STATUSES.includes(row.status)) {
    throw Object.assign(new Error(`Image job in status '${row.status}' cannot be deleted.`), { code: 'IMAGE_JOB_IN_FLIGHT' });
  }
  unlinkStoredImage(row.storage_path);
  db.prepare('DELETE FROM story_image_jobs WHERE job_id=?').run(jobId);
  log(db, { workspace_id: row.workspace_id, mode: 'image_engine', event_type: 'image.job.deleted', payload: { job_id: jobId, status: row.status } });
  return { job_id: jobId, workspace_id: row.workspace_id, deleted: true };
}

export function pruneOldImageJobs(db, { workspace_id, maxAgeMs = 30 * 24 * 60 * 60 * 1000 } = {}) {
  ensureImageEngineSchema(db);
  const workspaceId = text(workspace_id);
  if (!workspaceId) throw new Error('workspace_id is required.');
  const cutoff = Date.now() - Math.max(0, Number(maxAgeMs) || 0);
  const rows = db.prepare(`SELECT job_id,storage_path FROM story_image_jobs WHERE workspace_id=? AND status IN ('succeeded','failed') AND created_at<?`)
    .all(workspaceId, cutoff);
  for (const row of rows) {
    unlinkStoredImage(row.storage_path);
    db.prepare('DELETE FROM story_image_jobs WHERE job_id=?').run(row.job_id);
  }
  return { workspace_id: workspaceId, removed: rows.length };
}

export function imageEngineOverview(db) {
  ensureImageEngineSchema(db);
  reconcileUncertainReservations(db);
  const totals = db.prepare(`SELECT COUNT(*) total_jobs,
    SUM(CASE WHEN status='succeeded' THEN 1 ELSE 0 END) succeeded_count,
    SUM(CASE WHEN status='failed' THEN 1 ELSE 0 END) failed_count,
    SUM(CASE WHEN status IN ('queued','submitting','processing') THEN 1 ELSE 0 END) in_flight_count,
    SUM(CASE WHEN status='provider_unconfigured' THEN 1 ELSE 0 END) unconfigured_count,
    SUM(CASE WHEN status='submission_reconciliation_required' THEN 1 ELSE 0 END) reconciliation_required_count,
    COALESCE(SUM(estimated_cost_usd),0) total_estimated_cost_usd
    FROM story_image_jobs`).get();
  const recentJobs = db.prepare(`SELECT job_id,workspace_id,purpose,visual_style,status,provider_model,estimated_cost_usd,NULL AS actual_cost_usd,artifact_id,created_at,updated_at FROM story_image_jobs ORDER BY created_at DESC LIMIT 10`).all();
  const { token } = providerConfig();
  return {
    status: !token ? 'provider_unconfigured' : Number(totals.reconciliation_required_count || 0) ? 'reconciliation_required' : Number(totals.failed_count || 0) ? 'error' : Number(totals.in_flight_count || 0) ? 'in_flight' : 'idle',
    provider: 'replicate',
    provider_configured: Boolean(token),
    total_jobs: Number(totals.total_jobs || 0),
    succeeded_count: Number(totals.succeeded_count || 0),
    failed_count: Number(totals.failed_count || 0),
    in_flight_count: Number(totals.in_flight_count || 0),
    unconfigured_count: Number(totals.unconfigured_count || 0),
    reconciliation_required_count: Number(totals.reconciliation_required_count || 0),
    total_actual_cost_usd: null,
    total_estimated_cost_usd: Number(totals.total_estimated_cost_usd || 0),
    recent_jobs: recentJobs
  };
}
