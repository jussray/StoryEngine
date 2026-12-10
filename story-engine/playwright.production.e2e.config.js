import { readFileSync } from 'node:fs';
import { defineConfig } from '@playwright/test';
import localConfig from './playwright.frontdoor.config.js';
import { productionTarget } from './cloudflare-frontdoor/proof/production-target.js';

const contract = JSON.parse(readFileSync(new URL('./config/domain-authority.json', import.meta.url), 'utf8'));
const baseURL = productionTarget(contract, process.env.EXPECTED_RUNTIME_SHA);
// Same production origin assertions as playwright.production.config.js, but
// for the e2e suite (Story-to-MP4 path) instead of the frontdoor proof specs.
// The shared production config must keep testDir './cloudflare-frontdoor/proof'
// for cloudflare-production-proof.yml, so this file overrides testDir only
// (plus a longer timeout: the video render against a remote origin takes
// longer than the 45s frontdoor budget).
const { webServer, ...shared } = localConfig;

export default defineConfig({
  ...shared,
  testDir: './e2e',
  timeout: 300_000,
  expect: { timeout: 60_000 },
  use: { ...shared.use, baseURL },
  reporter: [['list'], ['html', { outputFolder: 'playwright-report/production-e2e', open: 'never' }], ...(process.env.CI ? [['github']] : [])],
  outputDir: 'test-results/production-e2e'
});
