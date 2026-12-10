import { readFileSync } from 'node:fs';
import { defineConfig } from '@playwright/test';
import localConfig from './playwright.frontdoor.config.js';
import { productionTarget } from './cloudflare-frontdoor/proof/production-target.js';

const contract = JSON.parse(readFileSync(new URL('./config/domain-authority.json', import.meta.url), 'utf8'));
const baseURL = productionTarget(contract, process.env.EXPECTED_RUNTIME_SHA);
// Reuse the same assertions, but never start a local Wrangler worker.
const { webServer, ...shared } = localConfig;

export default defineConfig({
  ...shared,
  use: { ...shared.use, baseURL },
  reporter: [['list'], ['html', { outputFolder: 'playwright-report/production-frontdoor', open: 'never' }], ...(process.env.CI ? [['github']] : [])],
  outputDir: 'test-results/production-frontdoor'
});
