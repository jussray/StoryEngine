import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../public/chapters.js', import.meta.url), 'utf8');
const health = source.slice(source.indexOf('async function loadHealth()'), source.indexOf('async function loadChapters('));
async function run(state, incidents, status = 200) {
  const elements = new Map();
  const document = { getElementById(id) {
    if (!elements.has(id)) elements.set(id, { textContent: '', className: 'health-text-good' });
    return elements.get(id);
  }};
  const context = { document, workspace_id: 'test', fetch: async () => ({ ok: status === 200, status, json: async () => state }), api: async () => { if (incidents instanceof Error) throw incidents; return incidents; } };
  await vm.runInNewContext(health + '\nloadHealth()', context);
  return elements.get('healthStatus');
}
for (const [name, state, incidents, status, label, style] of [
  ['missing state', null, [], 404, 'Unknown', 'health-text-watch'],
  ['clean evaluated state', { version: 1 }, [], 200, 'Healthy', 'health-text-good'],
  ['review incident', null, [{ severity: 'sev2' }], 404, 'Needs review', 'health-text-watch'],
  ['critical incident', null, [{ severity: 'sev3' }], 404, 'Critical', 'health-text-critical'],
  ['state request failure', null, [], 500, 'Unavailable', 'health-text-watch'],
  ['incident request failure', { version: 1 }, new Error('offline'), 200, 'Unavailable', 'health-text-watch'],
  ['malformed state', {}, [], 200, 'Unknown', 'health-text-watch'],
]) test(name, async () => { const result = await run(state, incidents, status); assert.equal(result.textContent, label); assert.equal(result.className, style); });
