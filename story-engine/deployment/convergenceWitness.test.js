import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateConvergence } from './convergenceWitness.js';

const MAIN = 'a'.repeat(40);
const OLD = 'b'.repeat(40);

test('converged when production identity equals main', () => {
  const v = evaluateConvergence({ mainSha: MAIN, health: { status: 'ok' }, identity: { release_sha: MAIN } });
  assert.equal(v.converged, true);
});

test('fails loudly when production lags main (watched-files skip)', () => {
  const v = evaluateConvergence({ mainSha: MAIN, health: { status: 'ok' }, identity: { release_sha: OLD } });
  assert.equal(v.converged, false);
  assert.equal(v.reason, 'production-lags-main');
});

test('missing identity never passes', () => {
  assert.equal(evaluateConvergence({ mainSha: MAIN, health: { status: 'ok' }, identity: null }).converged, false);
});

test('invalid main sha never passes', () => {
  assert.equal(evaluateConvergence({ mainSha: 'nope', health: { status: 'ok' }, identity: { release_sha: MAIN } }).converged, false);
});
