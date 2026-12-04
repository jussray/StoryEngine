import { test, expect } from '@playwright/test';
import { establishBrowserSession } from './session.js';

test('Writing Room never renders missing or unavailable continuity evidence as green', async ({ page }) => {
  await establishBrowserSession(page);

  let mode = 'unknown';
  const states = {
    unknown: {
      status: 'unknown',
      label: 'Unknown',
      evidence_observed: false,
      safe_to_render_green: false,
      state_version: null,
      pov: null,
      active_incident_count: 0,
      highest_severity: null
    },
    healthy: {
      status: 'healthy',
      label: 'Healthy',
      evidence_observed: true,
      safe_to_render_green: true,
      state_version: 2,
      pov: 'third_person',
      active_incident_count: 0,
      highest_severity: null
    },
    critical: {
      status: 'critical',
      label: 'Critical',
      evidence_observed: true,
      safe_to_render_green: false,
      state_version: 3,
      pov: 'third_person',
      active_incident_count: 1,
      highest_severity: 'sev3'
    }
  };

  await page.route('**/api/story/workspace-evidence', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ workspace_id: 'workspace-evidence', title: 'Evidence Story' })
  }));
  await page.route('**/api/chapters/workspace-evidence', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: '[]'
  }));
  await page.route('**/api/intents/continuity-health/workspace-evidence', route => {
    if (mode === 'unavailable') return route.abort();
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(states[mode])
    });
  });

  await page.goto('/chapters.html?workspace_id=workspace-evidence');

  await expect(page.locator('#healthStatus')).toHaveText('Unknown');
  await expect(page.locator('#healthStatus')).toHaveClass(/health-text-watch/);
  await expect(page.locator('#lindyBadge')).toHaveText('Not evaluated');
  await expect(page.locator('#lindyBadge')).toHaveClass(/health-watch/);
  await expect(page.locator('#lindyBadge')).not.toHaveClass(/health-good/);

  mode = 'healthy';
  await page.reload();
  await expect(page.locator('#healthStatus')).toHaveText('Healthy');
  await expect(page.locator('#healthStatus')).toHaveClass(/health-text-good/);
  await expect(page.locator('#stateVersion')).toHaveText('v2');

  mode = 'critical';
  await page.reload();
  await expect(page.locator('#healthStatus')).toHaveText('Critical');
  await expect(page.locator('#healthStatus')).toHaveClass(/health-text-critical/);
  await expect(page.locator('#activeDrift')).toHaveText('1');

  mode = 'unavailable';
  await page.reload();
  await expect(page.locator('#healthStatus')).toHaveText('Unavailable');
  await expect(page.locator('#healthStatus')).toHaveClass(/health-text-watch/);
});
