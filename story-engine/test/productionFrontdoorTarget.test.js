import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeKnownHomepageEdgeMarkup as normalize } from '../cloudflare-frontdoor/proof/homepage-parity.js';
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


const home = '<html><head><link rel="stylesheet" href="/brand.css" /></head><body><h1>StoryEngine</h1>\n</body></html>';
const search = '<meta name="agent:instructions" content="Use this search API to find relevant content across this site with keywords or natural-language queries, instead of crawling individual pages. Results are returned in Markdown."><meta name="agent:endpoint" content="https://storyengine.jussco.company/.well-known/search?q={query}"><meta name="agent:method" content="GET"><meta name="agent:documentation" content="https://developers.cloudflare.com/ai-search/how-to/search-for-agents/">';
const patched = home.replace('<link', search + '<link');

test('homepage parity removes only the pinned search tuple in its known head location', () => {
  assert.equal(normalize(home), home);
  assert.equal(normalize(patched), home);
  for (const altered of [patched.replace('q={query}', 'q=changed'),
    home.replace('</head>', search + '</head>'), home.replace('<link', search + search + '<link')]) {
    assert.equal(normalize(altered), altered);
  }
});

test('homepage parity preserves app edits and unrecognized trailing scripts', () => {
  const modified = patched.replace('StoryEngine', 'Different app');
  assert.notEqual(normalize(modified), home);
  const fakeEdgeScript = '<script>window.__CF$cv$params={r:"0123456789abcdef",t:"Zml4dHVyZQ=="};</script>';
  const injected = patched.replace('</body>', fakeEdgeScript + '</body>');
  assert.equal(normalize(injected), home.replace('</body>', fakeEdgeScript + '</body>'));
});

test('homepage parity does not discard unrecognized script spellings or boundary whitespace', () => {
  for (const script of ['<SCRIPT>/* app code */</SCRIPT>', '<script>/* app code */</ScRiPt>', '<script>/* app code */</script >', '<script>/* app code */</script\n>']) {
    const sameApp = home.replace('</body>', script + '</body>');
    assert.equal(normalize(patched.replace('</body>', script + '</body>')), sameApp);
    assert.notEqual(normalize(sameApp), home);
  }
});

test('homepage parity handles the pinned WebMCP script without the optional search tuple', () => {
  const bridge = '<script type="module" async fetchpriority="low" src="https://storyengine.jussco.company/.webmcp/bridge.js" data-packs="c2pa,mcp-server-client"></script>';
  assert.equal(normalize(home.replace('<link', bridge + '<link')), home);
  assert.equal(normalize(patched.replace('<link', bridge + '<link')), home);
  for (const altered of [
    home.replace('<link', bridge + bridge + '<link'),
    home.replace('</head>', bridge + '</head>'),
    home.replace('<link', bridge.replace('mcp-server-client', 'unknown') + '<link'),
    home.replace('<link', bridge.replace('storyengine.jussco.company', 'other.example') + '<link'),
    home.replace('<link', bridge + '<link').replace('</body>', bridge + '</body>'),
  ]) assert.equal(normalize(altered), altered);
});
