import { defineConfig, devices } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const playwrightRuntimeId = `${process.pid}-${Date.now()}`;
const playwrightExpectedHeadSha = process.env.EXPECTED_HEAD_SHA || 'b'.repeat(40);
// Runner and test workers share a new isolated database, never the deployment DB.
const playwrightDbPath = process.env.L99_PLAYWRIGHT_DB_PATH
  || join(mkdtempSync(join(tmpdir(), 'l99-playwright-')), 'l99.db');
process.env.L99_PLAYWRIGHT_DB_PATH = playwrightDbPath;

export default defineConfig({
  testDir: './e2e',
  timeout: 30_000,
  expect: { timeout: 5_000 },
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: 'http://127.0.0.1:3000',
    trace: 'retain-on-failure'
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: 'npm start',
    url: 'http://127.0.0.1:3000/guardrails',
    reuseExistingServer: false,
    timeout: 45_000,
    env: {
      ...process.env,
      PORT: '3000',
      NODE_ENV: 'test',
      EXPECTED_HEAD_SHA: playwrightExpectedHeadSha,
      // Browser proof must never depend on or mutate tracked repository SQLite/WAL
      // state. Production still requires its provider-mounted persistent path.
      L99_DB_PATH: playwrightDbPath,
      L99_VIDEO_OUTPUT_DIR: process.env.L99_VIDEO_OUTPUT_DIR || `/tmp/l99-playwright-video-${playwrightRuntimeId}`,
      API_KEY: process.env.API_KEY || 'playwright-test-key',
      L99_API_KEYS_JSON: process.env.L99_API_KEYS_JSON || JSON.stringify([
        {
          key: 'playwright-test-key',
          actor_id: 'playwright-admin-human',
          tenant_id: 'playwright',
          role: 'administrator',
          principal_type: 'human',
          workspace_ids: ['*']
        },
        {
          key: 'playwright-scoped-key',
          actor_id: 'playwright-scoped-actor',
          tenant_id: 'playwright',
          role: 'creator',
          principal_type: 'human',
          workspace_ids: ['playwright-allowed-workspace']
        },
        {
          key: 'playwright-tenant-creator-key',
          actor_id: 'playwright-tenant-creator',
          tenant_id: 'playwright',
          role: 'creator',
          workspace_ids: []
        },
        {
          key: 'playwright-other-admin-key',
          actor_id: 'playwright-other-admin-actor',
          tenant_id: 'other-internal-service',
          role: 'administrator',
          workspace_ids: ['*']
        },
        {
          key: 'playwright-other-fcr-admin-key',
          actor_id: 'other-fcr-admin',
          tenant_id: 'founder-control-room',
          role: 'administrator',
          workspace_ids: ['*']
        },
        {
          key: 'playwright-admin-key',
          actor_id: 'fcr-storyengine-control-room',
          tenant_id: 'founder-control-room',
          role: 'administrator',
          workspace_ids: ['*']
        }
      ]),
      SOURCE_CANON_PROVIDER: process.env.SOURCE_CANON_PROVIDER || 'local',
      OODA_INTERVAL_MS: '250',
      RUNTIME_SCAN_INTERVAL_MS: '3600000',
      RUNTIME_DRAIN_INTERVAL_MS: '3600000'
    }
  }
});
