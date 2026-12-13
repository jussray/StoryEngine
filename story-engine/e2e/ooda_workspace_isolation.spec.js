import { test, expect } from '@playwright/test';
import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { relative, isAbsolute, basename } from 'node:path';

import { CREATOR_BOOTSTRAP_KEY, establishBrowserSession } from './session.js';

const DB_PATH = process.env.L99_PLAYWRIGHT_DB_PATH;
function assertIsolatedDb() {
  const location = DB_PATH && relative(tmpdir(), DB_PATH);
  if (!location || isAbsolute(location) || !/^l99-playwright-[^/\\]+[/\\]l99\.db$/.test(location)
      || basename(DB_PATH) !== 'l99.db' || !existsSync(DB_PATH)) {
    throw new Error('Expected initialized isolated Playwright database; refusing repository or production DB access.');
  }
}

test('OODA snapshot, timeline, and live SSE enforce global administrator authority', async ({ page }) => {
  assertIsolatedDb();
  const nonce = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const correlationId = `playwright-ooda-correlation-${nonce}`;
  const allowedIncidentId = `playwright-ooda-allowed-${nonce}`;
  const forbiddenIncidentId = `playwright-ooda-forbidden-${nonce}`;
  const allowedWorkspace = 'playwright-allowed-workspace';
  const forbiddenWorkspace = 'playwright-forbidden-workspace';

  const db = new DatabaseSync(DB_PATH);
  const insert = db.prepare(`
    INSERT INTO lindymode_incidents (
      incident_id, correlation_id, workspace_id, event_type, severity, status,
      reason, drift_score, details_json, created_at
    ) VALUES (?, ?, ?, 'PLAYWRIGHT_ISOLATION', 'sev2', 'active', ?, 0.5, '{}', ?)
  `);
  const now = Date.now();
  insert.run(allowedIncidentId, correlationId, allowedWorkspace, 'allowed workspace incident', now);
  insert.run(forbiddenIncidentId, correlationId, forbiddenWorkspace, 'forbidden workspace incident', now + 1);
  db.close();

  try {
    await establishBrowserSession(page, CREATOR_BOOTSTRAP_KEY);
    const creator = await page.goto('/story_engine.html');
    expect(creator?.status()).toBe(200);


    // Scoped creator access to global operational telemetry is denied.
    for (const path of ['/api/ooda/snapshot', `/api/ooda/timeline/${correlationId}`, '/api/ooda/incidents']) {
      const denied = await page.context().request.get(path, { failOnStatusCode: false });
      expect(denied.status(), path).toBe(403);
    }
    expect((await page.context().request.post('/api/auth/logout')).status()).toBe(200);
    await establishBrowserSession(page);
    await page.goto('/control_room.html');

    // Only a global administrator may observe both isolated synthetic workspaces.
    const snapshotResponse = await page.context().request.get('/api/ooda/snapshot');
    expect(snapshotResponse.status()).toBe(200);
    const snapshot = await snapshotResponse.json();
    expect(snapshot.incidents.some(incident => incident.incident_id === allowedIncidentId)).toBe(true);
    expect(snapshot.incidents.some(incident => incident.incident_id === forbiddenIncidentId)).toBe(true);

    const timelineResponse = await page.context().request.get(`/api/ooda/timeline/${correlationId}`);
    expect(timelineResponse.status()).toBe(200);
    const timeline = await timelineResponse.json();
    expect(timeline.timeline.some(item => item.incident_id === allowedIncidentId)).toBe(true);
    expect(timeline.timeline.some(item => item.incident_id === forbiddenIncidentId)).toBe(true);

    const liveIncidents = await page.evaluate(({ allowedIncidentId: expectedIncidentId, forbiddenIncidentId: otherIncidentId }) => new Promise((resolve, reject) => {
      const source = new EventSource('/api/ooda/incidents');
      const timer = setTimeout(() => {
        source.close();
        reject(new Error('Timed out waiting for global-administrator OODA SSE incidents.'));
      }, 5000);

      source.addEventListener('incidents', event => {
        const incidents = JSON.parse(event.data || '[]');
        if (![expectedIncidentId, otherIncidentId].every(id => incidents.some(incident => incident.incident_id === id))) return;
        clearTimeout(timer);
        source.close();
        resolve(incidents);
      });
    }), { allowedIncidentId, forbiddenIncidentId });

    expect(liveIncidents.some(incident => incident.incident_id === allowedIncidentId)).toBe(true);
    expect(liveIncidents.some(incident => incident.incident_id === forbiddenIncidentId)).toBe(true);
  } finally {
    const cleanup = new DatabaseSync(DB_PATH);
    cleanup.prepare('DELETE FROM lindymode_incidents WHERE incident_id IN (?, ?)')
      .run(allowedIncidentId, forbiddenIncidentId);
    cleanup.close();
  }
});

test('all operator SSE endpoints require a server-issued administrator session', async ({ page, request }) => {
  const streams = [
    { path: '/api/control-room/stream', eventType: 'snapshot', array: false },
    { path: '/api/performance/stream', eventType: 'performance', array: false },
    { path: '/api/ooda/incidents', eventType: 'incidents', array: true },
  ];

  for (const { path } of streams) {
    const anonymous = await request.get(path, { failOnStatusCode: false, timeout: 5000 });
    expect(anonymous.status(), path).toBe(401);
  }

  await establishBrowserSession(page, CREATOR_BOOTSTRAP_KEY);
  for (const { path } of streams) {
    const denied = await page.context().request.get(path, { failOnStatusCode: false, timeout: 5000 });
    expect(denied.status(), path).toBe(403);
  }

  expect((await page.context().request.post('/api/auth/logout')).status()).toBe(200);
  await establishBrowserSession(page);
  // The public guardrails document intentionally disallows network connections.
  const operatorPage = await page.goto('/control_room.html');
  expect(operatorPage?.status()).toBe(200);

  const payloadShapes = await page.evaluate(async (endpoints) => Promise.all(endpoints.map(({ path, eventType, array }) =>
    new Promise((resolve, reject) => {
      const source = new EventSource(path);
      const finish = (error, value) => {
        clearTimeout(timer);
        source.close();
        if (error) reject(error);
        else resolve(value);
      };
      const timer = setTimeout(() => finish(new Error('SSE timeout: ' + path)), 10000);
      source.addEventListener('error', () => finish(new Error('SSE failure: ' + path)));
      source.addEventListener(eventType, event => {
        try {
          const data = JSON.parse(event.data);
          finish(null, array ? Array.isArray(data) : data !== null && typeof data === 'object' && !Array.isArray(data));
        } catch (error) {
          finish(error);
        }
      }, { once: true });
    })
  )), streams);

  expect(payloadShapes).toEqual([true, true, true]);
});


test('private draft EPUB download enforces workspace access and rejects incomplete manuscripts', async ({ page, request }) => {
  assertIsolatedDb();
  const workspaceId = 'playwright-epub-' + Date.now() + '-' + Math.random().toString(16).slice(2);
  const path = '/api/workspaces/' + workspaceId + '/exports/epub';
  const db = new DatabaseSync(DB_PATH);
  const now = Date.now();
  db.prepare("INSERT INTO stories (workspace_id,title,tenant_id,created_by_actor_id,schema_version,created_at,updated_at) VALUES (?, 'EPUB proof', 'playwright','playwright-admin-human','1.0.0',?,?)").run(workspaceId,now,now);
  db.close();
  expect((await request.get(path, { failOnStatusCode: false })).status()).toBe(401);
  await establishBrowserSession(page, CREATOR_BOOTSTRAP_KEY);
  expect((await page.request.get(path, { failOnStatusCode: false })).status()).toBe(403);
  await page.request.post('/api/auth/logout');
  await establishBrowserSession(page);
  expect((await page.request.get(path, { failOnStatusCode: false })).status()).toBe(422);
  const seed = new DatabaseSync(DB_PATH);
  seed.prepare("INSERT INTO chapters (workspace_id,title,content,position,created_at,updated_at) VALUES (?,'Chapter one','Cloud helped the flowers.',0,?,?)").run(workspaceId,now,now);
  seed.close();
  const exportResponse = await page.request.get(path);
  expect(exportResponse.status()).toBe(200);
  expect(exportResponse.headers()['content-type']).toBe('application/epub+zip');
  expect(exportResponse.headers()['cache-control']).toBe('private, no-store');
  expect(exportResponse.headers()['content-disposition']).toContain('attachment');
  expect((await exportResponse.body()).readUInt32LE(0)).toBe(0x04034b50);
  await page.goto('/story_home.html?workspace_id=' + workspaceId);
  const button = page.getByRole('button',{name:'Download private draft EPUB'});
  await expect(button).toBeEnabled();
  const [download] = await Promise.all([page.waitForEvent('download'), button.click()]);
  expect(download.suggestedFilename()).toBe('epub-proof.epub');
  await expect(page.locator('#pageStatus')).toContainText('Publication approval is separate');

  // A run-status outage must not lock a saved, authorized manuscript.
  await page.route('**/api/story-engine/workspaces/' + workspaceId + '/latest-run', route =>
    route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'offline' }) }));
  await page.reload();
  await expect(page.locator('#progressMeta')).toContainText('Run status unavailable');
  await expect(page.locator('#storyTitle')).toHaveText('EPUB proof');
  await expect(page.locator('#convertSection')).toBeHidden();
  await expect(button).toBeEnabled();
  const [offlineDownload] = await Promise.all([page.waitForEvent('download'), button.click()]);
  expect(offlineDownload.suggestedFilename()).toBe('epub-proof.epub');
});
