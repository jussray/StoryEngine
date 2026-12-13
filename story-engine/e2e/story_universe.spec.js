import { test, expect } from '@playwright/test';
import { establishBrowserSession } from './session.js';

const apiKey = 'playwright-test-key';
const headers = { 'x-api-key': apiKey, 'Content-Type': 'application/json' };

test('Story Universe persists creator-locked canon through the real runtime', async ({ page, request }) => {
  const storyResponse = await request.post('/api/story', {
    headers,
    data: {
      title: `Universe Proof ${Date.now()}`,
      genre: 'fantasy',
      pitch: 'A creator-owned world whose facts survive every format.'
    }
  });
  expect(storyResponse.status()).toBe(201);
  const story = await storyResponse.json();
  const workspaceId = story.workspace_id;
  expect(story.project_memory.version).toBe(1);
  expect(story.project_memory.memory_hash).toMatch(/^sha256:/);

  await establishBrowserSession(page);
  await page.goto(`/story_universe.html?workspace_id=${encodeURIComponent(workspaceId)}`);

  await expect(page.getByTestId('story-universe')).toBeVisible();
  await expect(page.locator('#pageStatus')).toContainText('Runtime connected');
  await expect(page.locator('#anchorCount')).toHaveText('0');
  await expect(page.locator('#memoryVersion')).toHaveText('v1');
  await expect(page.locator('#writerLink')).toHaveAttribute(
    'href',
    `/chapters.html?workspace_id=${encodeURIComponent(workspaceId)}`
  );
  await expect(page.locator('#bookFormat')).toHaveAttribute(
    'href',
    `/chapters.html?workspace_id=${encodeURIComponent(workspaceId)}`
  );

  await page.locator('#kind').selectOption('character');
  await page.locator('#key').fill('protagonist.name');
  await page.locator('#value').fill('Nia Vale is the protagonist.');
  await page.locator('#locked').check();
  await page.locator('#saveCanon').click();

  await expect(page.locator('#formStatus')).toContainText('Persisted');
  let canonRow = page.getByTestId('canon-row').filter({ hasText: 'protagonist.name' });
  await expect(canonRow).toContainText('Nia Vale is the protagonist.');
  await expect(canonRow).toContainText('Creator locked');
  await expect(page.locator('#anchorCount')).toHaveText('1');
  await expect(page.locator('#lockedCount')).toHaveText('1');
  await expect(page.locator('#memoryVersion')).toHaveText('v2');

  // Browser reload is the boundary that catches presentation-only fake state.
  await page.reload();
  await expect(page.locator('#pageStatus')).toContainText('Runtime connected');
  canonRow = page.getByTestId('canon-row').filter({ hasText: 'protagonist.name' });
  await expect(canonRow).toContainText('Nia Vale is the protagonist.');

  let canonResponse = await request.get(`/api/memory/${encodeURIComponent(workspaceId)}/canon`, { headers });
  expect(canonResponse.ok()).toBe(true);
  let canon = await canonResponse.json();
  expect(canon.anchor_count).toBe(1);
  expect(canon.locked_count).toBe(1);
  expect(canon.anchors.character['protagonist.name']).toEqual({
    value: 'Nia Vale is the protagonist.',
    locked: true,
    source: 'human'
  });

  // Exercise the creator-facing unlock route through the real browser form.
  await page.locator('#kind').selectOption('character');
  await page.locator('#key').fill('protagonist.name');
  await page.locator('#value').fill('Nia Vale leads the expedition.');
  await page.locator('#locked').uncheck();
  await page.locator('#saveCanon').click();

  await expect(page.locator('#formStatus')).toContainText('Persisted');
  canonRow = page.getByTestId('canon-row').filter({ hasText: 'protagonist.name' });
  await expect(canonRow).toContainText('Nia Vale leads the expedition.');
  await expect(canonRow).toContainText('Editable canon');
  await expect(page.locator('#lockedCount')).toHaveText('0');
  await expect(page.locator('#memoryVersion')).toHaveText('v3');

  await page.reload();
  await expect(page.locator('#pageStatus')).toContainText('Runtime connected');
  canonRow = page.getByTestId('canon-row').filter({ hasText: 'protagonist.name' });
  await expect(canonRow).toContainText('Nia Vale leads the expedition.');
  await expect(canonRow).toContainText('Editable canon');

  canonResponse = await request.get(`/api/memory/${encodeURIComponent(workspaceId)}/canon`, { headers });
  expect(canonResponse.ok()).toBe(true);
  canon = await canonResponse.json();
  expect(canon.anchor_count).toBe(1);
  expect(canon.locked_count).toBe(0);
  expect(canon.anchors.character['protagonist.name']).toEqual({
    value: 'Nia Vale leads the expedition.',
    locked: false,
    source: 'human'
  });

  const projectMemoryResponse = await request.get(
    `/api/memory/${encodeURIComponent(workspaceId)}/project`,
    { headers }
  );
  expect(projectMemoryResponse.ok()).toBe(true);
  const projectMemory = await projectMemoryResponse.json();
  expect(projectMemory.version).toBe(3);
  expect(projectMemory.snapshot.canon.anchor_count).toBe(1);
  expect(projectMemory.snapshot.canon.anchors.character['protagonist.name'].value)
    .toBe('Nia Vale leads the expedition.');

  const historyResponse = await request.get(
    `/api/memory/${encodeURIComponent(workspaceId)}/project/versions`,
    { headers }
  );
  expect(historyResponse.ok()).toBe(true);
  const history = await historyResponse.json();
  expect(history.versions.map(item => item.version).slice(0, 3)).toEqual([3, 2, 1]);
  expect(new Set(history.versions.slice(0, 3).map(item => item.memory_hash)).size).toBe(3);

  const firstVersionResponse = await request.get(
    `/api/memory/${encodeURIComponent(workspaceId)}/project/versions/1`,
    { headers }
  );
  expect(firstVersionResponse.ok()).toBe(true);
  const firstVersion = await firstVersionResponse.json();
  expect(firstVersion.version).toBe(1);
  expect(firstVersion.snapshot.canon.anchor_count).toBe(0);

  await page.goto(`/story_engine.html?workspace_id=${encodeURIComponent(workspaceId)}`);
  const universeLink = page.getByTestId('story-universe-link');
  await expect(universeLink).toBeVisible();
  await expect(universeLink).toHaveAttribute(
    'href',
    `/story_universe.html?workspace_id=${encodeURIComponent(workspaceId)}`
  );
  await expect(page.getByTestId('writing-room-link')).toHaveCount(0);
});
