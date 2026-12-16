import { test, expect } from '@playwright/test';
import { establishBrowserSession, CREATOR_BOOTSTRAP_KEY } from './session.js';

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


test('Control Room shows historical seed phases without treating unknown evidence as ready', async ({ page }) => {
  await establishBrowserSession(page);
  await page.route('**/api/control-room/stream', route => route.abort());
  await page.route('**/api/control-room/overview', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify({
      control_room_generated_at: 1000,
      seed_validation_receipts: [
        { workspace_id: 'seed-one', observed_at: 900, status: 'unknown', phases: {} },
        { workspace_id: 'seed-two', observed_at: 800, status: 'blocked_lindymode',
          phases: { lindymode_validation: 'blocked', ooda_decision: 'not_run', redteam_seed_check: 'not_run' } },
        { workspace_id: 'seed-three', observed_at: 700, status: 'conversion_ready',
          phases: { lindymode_validation: 'completed', ooda_decision: 'completed', redteam_seed_check: 'completed' } }
      ]
    })
  }));
  await page.goto('/control_room.html');
  const section = page.getByTestId('seed-validation-section');
  await expect(section).toContainText('Historical seed checks only');
  await expect(section.locator('#seedReceiptCount')).toHaveText('3 observed receipts');
  const titles = section.locator('.row-title');
  await expect(titles.nth(0)).toHaveText('unknown');
  await expect(titles.nth(0)).not.toHaveClass(/green/);
  await expect(titles.nth(1)).toHaveClass(/red/);
  await expect(section).toContainText('OODA: not run · Redteam: not run');
  await expect(titles.nth(2)).toHaveText('Conversion-ready at observation');
});


test('Control Room artifact catalog uses a workspace-scoped summary and shows content hash', async ({ page }) => {
  await establishBrowserSession(page);
  await page.route('**/api/control-room/stream', route => route.abort());
  await page.route('**/api/control-room/overview', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify({
      control_room_generated_at: 1000, workspaces: [{ workspace_id: 'test-workspace', title: 'Test Workspace' }]
    })
  }));
  await page.route('**/api/workspaces/test-workspace/artifacts?view=summary&limit=50', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify([
      { artifact_id: 'test-artifact', title: 'Stored manuscript', kind: 'html_preview', run_id: 'run-one',
        validation_status: 'unknown', content_hash: 'a'.repeat(64) }
    ])
  }));
  await page.goto('/control_room.html');
  const section = page.getByTestId('artifact-explorer');
  await section.locator('#artifactWorkspace').selectOption('test-workspace');
  await expect(section.locator('#artifactCatalog')).toContainText('Stored manuscript');
  await expect(section.locator('#artifactCatalog')).toContainText('unknown');
  await expect(section.locator('#artifactCatalog')).toContainText('Content hash: ' + 'a'.repeat(64));
  await expect(section.getByRole('link', { name: 'Open artifact preview' })).toHaveAttribute('href','/api/artifacts/test-artifact/html');
});


test('JussPay catalog observation is operator-only and does not enable checkout', async ({ page, request }) => {
  const path='/api/control-room/jusspay/status';
  expect((await request.get(path,{failOnStatusCode:false})).status()).toBe(401);
  await establishBrowserSession(page, CREATOR_BOOTSTRAP_KEY);
  expect((await page.request.get(path,{failOnStatusCode:false})).status()).toBe(403);
  await page.request.post('/api/auth/logout');
  await establishBrowserSession(page);
  let calls=0;
  let observation={provider:'jusspay',product:'storyengine',catalog_status:'not_listed',checkout_enabled:false,payment_verified:false,entitlement_verified:false,evidence_scope:'catalog_only'};
  await page.route('**/api/control-room/jusspay/status', route => {
    calls++;
    return route.fulfill({status:200,json:observation});
  });
  await page.goto('/control_room.html');
  const section=page.getByTestId('jusspay-status');
  await expect(section.locator('#jussPayReceipt')).toHaveText('Not checked.');
  expect(calls).toBe(0);
  await section.getByRole('button',{name:'Check catalog status'}).click();
  await expect(section.locator('#jussPayReceipt')).toContainText('StoryEngine not listed');
  await expect(section.locator('#jussPayReceipt')).toContainText('Checkout disabled');
  expect(calls).toBe(1);
  observation={...observation,catalog_status:'unknown',reason:'catalog_access_denied'};
  await section.getByRole('button',{name:'Check catalog status'}).click();
  await expect(section.locator('#jussPayReceipt')).toHaveText('Catalog access denied. Checkout disabled; payment and access not verified.');
  observation={...observation,reason:'unexpected provider message'};
  await section.getByRole('button',{name:'Check catalog status'}).click();
  await expect(section.locator('#jussPayReceipt')).toHaveText('Catalog status unknown. Checkout disabled; payment and access not verified.');
  observation={...observation,reason:'catalog_access_denied',checkout_enabled:true};
  await section.getByRole('button',{name:'Check catalog status'}).click();
  await expect(section.locator('#jussPayReceipt')).toHaveText('Catalog status unknown. Checkout disabled; payment and access not verified.');
  expect(calls).toBe(4);
});
