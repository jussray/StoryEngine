import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// Issue #212: preview deployment statuses must be rejected before runner
// allocation; only successful main/production deployments emit a signal.
const wf = readFileSync(new URL('../../.github/workflows/story-engine-production-signal.yml', import.meta.url), 'utf8');

test('production signal job filters deployment_status before allocating a runner', () => {
  assert.match(wf, /github\.event\.deployment_status\.state == 'success'/);
  assert.match(wf, /github\.event\.deployment\.ref == 'main'/);
  assert.match(wf, /github\.event\.deployment\.environment == 'production'/);
  assert.match(wf, /github\.event\.deployment\.environment == 'StoryEngine \/ production'/);
  assert.match(wf, /github\.event_name == 'workflow_dispatch'/);
});
