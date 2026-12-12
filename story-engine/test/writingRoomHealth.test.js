import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../public/chapters.js', import.meta.url), 'utf8');
const declaration = source.indexOf('let latestHealthRequest = 0;');
const health = source.slice(declaration >= 0 ? declaration : source.indexOf('async function loadHealth()'), source.indexOf('async function loadChapters('));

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
    active_incident_count: 0,
    highest_severity: null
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
  ['missing severity is not confirmed absence of incidents', { status: 'healthy', evidence_observed: true, safe_to_render_green: true, state_version: 1, active_incident_count: 0 }, 'Unknown', 'health-text-watch'],
  ['missing incident count is not clean evidence', { status: 'healthy', label: 'Healthy', evidence_observed: true, safe_to_render_green: true, state_version: 1 }, 'Unknown', 'health-text-watch']
]) {
  test(name, async () => {
    const rendered = await run(response);
    assert.equal(rendered.textContent, label);
    assert.equal(rendered.className, style);
  });
}

const evaluated = {status: 'healthy', safe_to_render_green: true, evidence_observed: true, state_version: 3, active_incident_count: 0, highest_severity: null, pov: 'first_person'};

function pendingHealthRequests() {
  const elements = new Map();
  const pending = [];
  const get = (id) => {
    if (!elements.has(id)) elements.set(id, {textContent: '', className: ''});
    return elements.get(id);
  };
  const refresh = vm.runInNewContext(health + '\nloadHealth', {
    document: {getElementById: get},
    workspace_id: 'test',
    api: () => new Promise((resolve, reject) => pending.push({resolve, reject})),
  });
  return {get, pending, refresh};
}

test('refresh masks previous continuity details until new evidence arrives', async () => {
  const {get, pending, refresh} = pendingHealthRequests();
  const first = refresh();
  pending.shift().resolve(evaluated);
  await first;
  assert.equal(get('stateVersion').textContent, 'v3');
  const second = refresh();
  const loading = ['activeDrift', 'povStatus', 'stateVersion'].map(id => get(id).textContent);
  pending.shift().resolve(evaluated);
  await second;
  assert.deepEqual(loading, ['—', 'Not set', '—']);
});

test('late healthy response cannot overwrite the latest unavailable state', async () => {
  const {get, pending, refresh} = pendingHealthRequests();
  const older = refresh();
  const newer = refresh();
  pending[1].reject(new Error('offline'));
  await newer;
  pending[0].resolve(evaluated);
  await older;
  assert.equal(get('healthStatus').textContent, 'Unavailable');
  assert.equal(get('stateVersion').textContent, '—');
});

test('late request failure cannot erase newer evaluated evidence', async () => {
  const {get, pending, refresh} = pendingHealthRequests();
  const older = refresh();
  const newer = refresh();
  pending[1].resolve(evaluated);
  await newer;
  pending[0].reject(new Error('offline'));
  await older;
  assert.equal(get('healthStatus').textContent, 'Healthy');
  assert.equal(get('stateVersion').textContent, 'v3');
});
