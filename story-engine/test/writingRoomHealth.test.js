import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../public/chapters.js', import.meta.url), 'utf8');
const health = source.slice(source.indexOf('async function loadHealth()'), source.indexOf('async function loadChapters('));

async function run(result) {
  const elements = new Map();
  const document = {
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, { textContent: '', className: 'health-text-good' });
      return elements.get(id);
    }
  };
  const context = {
    document,
    workspace_id: 'test',
    api: async () => {
      if (result instanceof Error) throw result;
      return result;
    }
  };
  await vm.runInNewContext(health + '\nloadHealth()', context);
  return elements.get('healthStatus');
}

for (const [name, result, label, style] of [
  ['missing state', {
    status: 'unknown',
    label: 'Unknown',
    evidence_observed: false,
    safe_to_render_green: false,
    state_version: null,
    active_incident_count: 0
  }, 'Unknown', 'health-text-watch'],
  ['clean evaluated state', {
    status: 'healthy',
    label: 'Healthy',
    evidence_observed: true,
    safe_to_render_green: true,
    state_version: 1,
    active_incident_count: 0
  }, 'Healthy', 'health-text-good'],
  ['review incident', {
    status: 'needs_review',
    label: 'Needs review',
    evidence_observed: false,
    safe_to_render_green: false,
    state_version: null,
    active_incident_count: 1,
    highest_severity: 'sev2'
  }, 'Needs review', 'health-text-watch'],
  ['critical incident', {
    status: 'critical',
    label: 'Critical',
    evidence_observed: false,
    safe_to_render_green: false,
    state_version: null,
    active_incident_count: 1,
    highest_severity: 'sev3'
  }, 'Critical', 'health-text-critical'],
  ['health request failure', new Error('offline'), 'Unavailable', 'health-text-watch'],
  ['malformed health response', {}, 'Unknown', 'health-text-watch'],
]) {
  test(name, async () => {
    const rendered = await run(result);
    assert.equal(rendered.textContent, label);
    assert.equal(rendered.className, style);
  });
}

for (const [name, response, label, style] of [
  ['unobserved green flag', { status: 'healthy', label: 'Healthy', evidence_observed: false, safe_to_render_green: true, state_version: 0, active_incident_count: 0 }, 'Unknown', 'health-text-watch'],
  ['missing state version', { status: 'healthy', label: 'Healthy', evidence_observed: true, safe_to_render_green: true, active_incident_count: 0 }, 'Unknown', 'health-text-watch'],
  ['review state with contradictory green flag', { status: 'needs_review', label: 'Healthy', evidence_observed: true, safe_to_render_green: true, state_version: 1, active_incident_count: 1 }, 'Needs review', 'health-text-watch'],
  ['critical severity outranks healthy claim', { status: 'healthy', label: 'Healthy', evidence_observed: true, safe_to_render_green: true, state_version: 1, active_incident_count: 1, highest_severity: 'sev3' }, 'Critical', 'health-text-critical'],
  ['missing incident count is not clean evidence', { status: 'healthy', label: 'Healthy', evidence_observed: true, safe_to_render_green: true, state_version: 1 }, 'Unknown', 'health-text-watch']
]) {
  test(name, async () => {
    const rendered = await run(response);
    assert.equal(rendered.textContent, label);
    assert.equal(rendered.className, style);
  });
}
