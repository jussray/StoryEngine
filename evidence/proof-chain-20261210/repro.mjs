// Local reproduction of the video_engine.spec.js test-1 cinematic render sequence.
// Mirrors playwright.config.js webServer env. Prints every status + the render body.
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const storyEngineDir = join(process.cwd(), 'repo', 'story-engine');
const dbPath = join(mkdtempSync(join(tmpdir(), 'l99-repro-')), 'l99.db');
const videoDir = process.env.REPRO_VIDEO_DIR || join(mkdtempSync(join(tmpdir(), 'l99-repro-video-')), 'out');

const env = {
  ...process.env,
  PORT: '3000',
  NODE_ENV: 'test',
  EXPECTED_HEAD_SHA: 'b'.repeat(40),
  L99_DB_PATH: dbPath,
  L99_VIDEO_OUTPUT_DIR: videoDir,
  API_KEY: 'playwright-test-key',
  L99_API_KEYS_JSON: JSON.stringify([
    { key: 'playwright-test-key', actor_id: 'playwright-admin-human', tenant_id: 'playwright', role: 'administrator', principal_type: 'human', workspace_ids: ['*'] },
    { key: 'playwright-scoped-key', actor_id: 'playwright-scoped-actor', tenant_id: 'playwright', role: 'creator', principal_type: 'human', workspace_ids: ['playwright-allowed-workspace'] }
  ]),
  SOURCE_CANON_PROVIDER: 'local',
  OODA_INTERVAL_MS: '250',
  RUNTIME_SCAN_INTERVAL_MS: '3600000',
  RUNTIME_DRAIN_INTERVAL_MS: '3600000'
};

const server = spawn('node', ['server.js'], { cwd: storyEngineDir, env, stdio: ['ignore', 'pipe', 'pipe'] });
server.stderr.on('data', d => process.stderr.write(`[server] ${d}`));

const base = 'http://127.0.0.1:3000';
const headers = { 'x-api-key': 'playwright-test-key', 'Content-Type': 'application/json' };

async function call(method, path, data) {
  const res = await fetch(base + path, {
    method,
    headers,
    body: data === undefined ? undefined : JSON.stringify(data)
  });
  const textBody = await res.text();
  let parsed;
  try { parsed = JSON.parse(textBody); } catch { parsed = textBody; }
  return { status: res.status, body: parsed };
}

async function waitUp() {
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(base + '/guardrails'); if (r.ok) return; } catch {}
    await new Promise(r => setTimeout(r, 500));
  }
  throw new Error('server did not come up');
}

try {
  await waitUp();
  console.log('server up, db =', dbPath);

  const story = await call('POST', '/api/story', {
    title: `Playwright Lantern ${Date.now()}`,
    genre: 'fantasy',
    pitch: 'A girl follows a glowing paper bird through a storm.'
  });
  console.log('story create:', story.status);
  const workspaceId = story.body.workspace_id;

  const chapter = await call('POST', `/api/chapters/${encodeURIComponent(workspaceId)}`, {
    title: 'The Paper Bird',
    content: 'Rain covered the street. A violet paper bird opened its wings and waited for Nia to follow.',
    position: 0,
    memory_patches: [{ entity_type: 'character', entity_id: 'nia', field: 'name', new_value: 'Nia' }]
  });
  console.log('chapter create:', chapter.status);

  const jobRes = await call('POST', '/api/video-engine/jobs', {
    workspace_id: workspaceId, mode: 'cinematic_3d', visual_style: 'cinematic_realism', quality: 'draft', aspect_ratio: '16:9'
  });
  console.log('job create:', jobRes.status);
  const job = jobRes.body;
  console.log('job status:', job.status, 'shots:', job.blueprint?.shots?.length);
  const [firstShot, secondShot] = job.blueprint.shots;

  const edit = await call('POST', `/api/video-engine/jobs/${encodeURIComponent(job.job_id)}/shot-plan`, {
    shots: [
      { shot_id: secondShot.shot_id, command: '/reaction Nia' },
      { shot_id: firstShot.shot_id, command: '/dolly-in Nia' }
    ]
  });
  console.log('shot-plan edit:', edit.status);
  const editedJob = edit.body;

  const artifact = await fetch(`${base}/api/video-engine/jobs/${encodeURIComponent(editedJob.job_id)}/html`, { headers });
  console.log('artifact html:', artifact.status);
  await artifact.text();

  const validation = await call('POST', `/api/video-engine/jobs/${encodeURIComponent(editedJob.job_id)}/validate`, {});
  console.log('validate:', validation.status, 'job status now:', validation.body.status);
  console.log('VALIDATION BODY:', JSON.stringify(validation.body.validation || validation.body, null, 2));

  const render = await call('POST', `/api/video-engine/jobs/${encodeURIComponent(editedJob.job_id)}/render`, {
    scene_count: 6, duration_seconds: 30, fps: 24, width: 320, height: 180
  });
  console.log('RENDER STATUS:', render.status);
  console.log('RENDER BODY:', JSON.stringify(render.body, null, 2));
} finally {
  server.kill('SIGTERM');
}
