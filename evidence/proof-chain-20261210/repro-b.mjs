// Failure B mechanism test: does delaying /api/video-engine/options reproduce
// "Import rejected: Production mode options are unavailable. Reload when connected."?
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const storyEngineDir = join(process.cwd(), 'repo', 'story-engine');
const require2 = createRequire(join(storyEngineDir, 'package.json'));
const { chromium } = require2('@playwright/test');
const dbPath = join(mkdtempSync(join(tmpdir(), 'l99-reprob-')), 'l99.db');
const videoDir = join(mkdtempSync(join(tmpdir(), 'l99-reprob-video-')), 'out');

const env = {
  ...process.env,
  PORT: '3000',
  NODE_ENV: 'test',
  EXPECTED_HEAD_SHA: 'b'.repeat(40),
  L99_DB_PATH: dbPath,
  L99_VIDEO_OUTPUT_DIR: videoDir,
  API_KEY: 'playwright-test-key',
  L99_API_KEYS_JSON: JSON.stringify([
    { key: 'playwright-test-key', actor_id: 'playwright-admin-human', tenant_id: 'playwright', role: 'administrator', principal_type: 'human', workspace_ids: ['*'] }
  ]),
  SOURCE_CANON_PROVIDER: 'local',
  OODA_INTERVAL_MS: '250',
  RUNTIME_SCAN_INTERVAL_MS: '3600000',
  RUNTIME_DRAIN_INTERVAL_MS: '3600000'
};

const server = spawn('node', ['server.js'], { cwd: storyEngineDir, env, stdio: ['ignore', 'pipe', 'pipe'] });
const base = 'http://127.0.0.1:3000';

async function waitUp() {
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(base + '/guardrails'); if (r.ok) return; } catch {}
    await new Promise(r => setTimeout(r, 500));
  }
  throw new Error('server did not come up');
}

const filePayload = {
  name: 'makevideo.json',
  mimeType: 'application/json',
  buffer: Buffer.from(JSON.stringify({
    schema: 'makevideo/storyboard/v1',
    title: 'Imported concept',
    format: '9:16',
    goal: 'Real action on screen',
    shots: [
      { id: 'a', title: 'Arrival', visual: 'Creator walks through a city street', duration: 4 },
      { id: 'b', title: 'Decision', visual: 'Creator reaches the studio door', duration: 5 }
    ]
  }))
};

async function runCase(browser, label, delayMs) {
  const context = await browser.newContext({ baseURL: base });
  const sessionRes = await context.request.post('/api/auth/session', {
    headers: { 'x-api-key': 'playwright-test-key', 'Content-Type': 'application/json' },
    data: {}
  });
  console.log(label, 'session status:', sessionRes.status());
  const page = await context.newPage();
  if (delayMs > 0) {
    await page.route('**/api/video-engine/options', async route => {
      await new Promise(r => setTimeout(r, delayMs));
      await route.continue();
    });
  }
  await page.goto('/video_studio.html');
  await page.getByTestId('makevideo-import').waitFor({ state: 'visible' });
  await page.getByTestId('makevideo-file').setInputFiles(filePayload);
  await page.waitForTimeout(2500);
  const status = await page.locator('#makeVideoImportStatus').textContent();
  console.log(label, 'import status:', JSON.stringify(status));
  await context.close();
}

try {
  await waitUp();
  const browser = await chromium.launch({ headless: true });
  await runCase(browser, 'CONTROL (no delay):', 0);
  await runCase(browser, 'DELAYED options 1500ms:', 1500);
  await browser.close();
} finally {
  server.kill('SIGTERM');
}
