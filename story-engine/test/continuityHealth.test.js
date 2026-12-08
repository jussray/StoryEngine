import test from 'node:test';
import assert from 'node:assert/strict';

import { continuityHealthFromEvidence } from '../lib/continuityHealth.js';

test('missing continuity evidence is unknown, never healthy', () => {
  const health = continuityHealthFromEvidence({ state: null, incidents: [] });

  assert.equal(health.status, 'unknown');
  assert.equal(health.label, 'Unknown');
  assert.equal(health.evidence_observed, false);
  assert.equal(health.safe_to_render_green, false);
});

test('evaluated continuity state with no active incidents is healthy', () => {
  const health = continuityHealthFromEvidence({
    state: { version: 2, pov: 'third_person' },
    incidents: []
  });

  assert.equal(health.status, 'healthy');
  assert.equal(health.label, 'Healthy');
  assert.equal(health.evidence_observed, true);
  assert.equal(health.safe_to_render_green, true);
});

test('active incidents require review and critical incidents outrank all other states', () => {
  const review = continuityHealthFromEvidence({
    state: { version: 1 },
    incidents: [{ severity: 'watch' }]
  });
  assert.equal(review.status, 'needs_review');
  assert.equal(review.safe_to_render_green, false);

  const critical = continuityHealthFromEvidence({
    state: { version: 3 },
    incidents: [{ severity: 'watch' }, { severity: 'sev3' }]
  });
  assert.equal(critical.status, 'critical');
  assert.equal(critical.label, 'Critical');
  assert.equal(critical.safe_to_render_green, false);
});
