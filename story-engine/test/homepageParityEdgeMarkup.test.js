import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeKnownHomepageEdgeMarkup } from '../cloudflare-frontdoor/proof/homepage-parity.js';

const metadata = '<meta name="agent:instructions" content="Use this search API to find relevant content across this site with keywords or natural-language queries, instead of crawling individual pages. Results are returned in Markdown."><meta name="agent:endpoint" content="https://storyengine.jussco.company/.well-known/search?q={query}"><meta name="agent:method" content="GET"><meta name="agent:documentation" content="https://developers.cloudflare.com/ai-search/how-to/search-for-agents/">';
const bridge = '<script type="module" async fetchpriority="low" src="https://storyengine.jussco.company/.webmcp/bridge.js" data-packs="c2pa,mcp-server-client"></script>';
const marker = '<link rel="stylesheet" href="/brand.css" />';
const origin = '<!doctype html><html><head><title>StoryEngine</title>'+marker+'</head><body>Stories remain intact</body></html>';
const edge = additions => origin.replace(marker, metadata + additions + marker);

test('real Cloudflare AI Search + WebMCP head insertion normalizes to unchanged Railway HTML', () => {
  assert.equal(normalizeKnownHomepageEdgeMarkup(edge(bridge)), origin);
});
test('already recognized pinned AI Search metadata still normalizes', () => {
  assert.equal(normalizeKnownHomepageEdgeMarkup(edge('')), origin);
});
test('unknown bridge script is never hidden by homepage parity normalization', () => {
  const altered = bridge.replace('/.webmcp/bridge.js', '/.webmcp/evil.js');
  assert.equal(normalizeKnownHomepageEdgeMarkup(edge(altered)), edge(altered));
});
test('a changed bridge attribute is not silently accepted', () => {
  const altered = bridge.replace('data-packs="c2pa,mcp-server-client"', 'data-packs="unknown"');
  assert.equal(normalizeKnownHomepageEdgeMarkup(edge(altered)), edge(altered));
});
test('repeated metadata and unexpected page changes remain visible', () => {
  const duplicated = edge(bridge).replace(metadata, metadata + metadata);
  assert.equal(normalizeKnownHomepageEdgeMarkup(duplicated), duplicated);
  const changedBody = edge(bridge).replace('Stories remain intact','Stories tampered');
  assert.notEqual(normalizeKnownHomepageEdgeMarkup(changedBody), origin);
});
test('one changed metadata block still permits only the exact pinned bridge normalization', () => {
  const changed = metadata.replace('Use this search API', 'Use the search API');
  const altered = origin.replace(marker, changed + bridge + marker);
  const expected = origin.replace(marker, changed + marker);
  assert.equal(normalizeKnownHomepageEdgeMarkup(altered), expected);
});
test('unexpected page changes remain visible after known bridge normalization', () => {
  const changedBody = edge(bridge).replace('Stories remain intact','Stories tampered');
  assert.notEqual(normalizeKnownHomepageEdgeMarkup(changedBody), origin);
});
