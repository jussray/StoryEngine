import test from 'node:test';
import assert from 'node:assert/strict';
import { productionTarget } from '../cloudflare-frontdoor/proof/production-target.js';

const contract = { mode: 'production', productionOrigin: 'https://storyengine.jussco.company', runtimeOrigin: 'https://story-engine-production-1e6b.up.railway.app' };
const sha = 'a'.repeat(40);

test('production proof binds to the canonical public HTTPS origin', () => {
  assert.equal(productionTarget(contract, sha), contract.productionOrigin);
});
test('production proof cannot target the upstream runtime, local preview, or another origin', () => {
  for (const change of [{ productionOrigin: contract.runtimeOrigin }, { productionOrigin: 'https://storyengine.jussco.company/path' }, { productionOrigin: 'http://storyengine.jussco.company' }, { runtimeOrigin: contract.productionOrigin }, { runtimeOrigin: 'http://localhost:3000' }, { mode: 'local-only' }]) {
    assert.throws(() => productionTarget({ ...contract, ...change }, sha));
  }
});
test('production proof requires an exact expected runtime commit', () => {
  for (const value of ['', 'a'.repeat(7), undefined, 'z'.repeat(40)]) {
    assert.throws(() => productionTarget(contract, value));
  }
});
