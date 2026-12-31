import { createHash } from 'node:crypto';

const fingerprint = value => createHash('sha256').update(value).digest('hex');

// Captured from the canonical public edge. Pin the exact allowed transformations
// so a new script, changed tracker, or unknown provider revision still fails proof.
const SEARCH_METADATA = '639006d563b568b62855d199e2afbe9d22158723c87a210109910ab138eaa75a';
const JAVASCRIPT_DETECTION = '94bfedc62ddc47d259f486dd6118ec7729241c031175a6fb90fc7a79dcd5459b';
const WEB_ANALYTICS = 'ed71f4fd0ae8dbcf205622dd60763f666f239245714ffe7bebceec8cbfaf5dda';
// Exact provider-observed head addition; unknown origins and scripts remain parity failures.
const WEB_MCP_BRIDGE = '<script type="module" async fetchpriority="low" src="https://storyengine.jussco.company/.webmcp/bridge.js" data-packs="c2pa,mcp-server-client"></script>';

function knownTailScript(script) {
  if (fingerprint(script) === WEB_ANALYTICS) return 'analytics';
  const params = script.match(/window\.__CF\$cv\$params=\{r:'([a-f0-9]{16})',t:'([A-Za-z0-9+/=]{8,40})'\}/);
  if (!params) return null;
  const [, ray, time] = params;
  if (!script.includes('/cdn-cgi/challenge-platform/scripts/jsd/main.js?ray=' + ray)) return null;
  const normalized = script
    .replace(`r:'${ray}',t:'${time}'`, "r:'<RAY>',t:'<TIME>'")
    .replace('?ray=' + ray, '?ray=<RAY>');
  return fingerprint(normalized) === JAVASCRIPT_DETECTION ? 'detection' : null;
}

export function normalizeKnownHomepageEdgeMarkup(html) {
  const headEnd = html.indexOf('</head>');
  if (headEnd < 0) return html;
  const metadata = /<meta name="agent:instructions"[^>]*><meta name="agent:endpoint"[^>]*><meta name="agent:method"[^>]*><meta name="agent:documentation"[^>]*>/g;
  const head = html.slice(0, headEnd);
  const tagged = [...head.matchAll(metadata)];
  const bridgeIndex = head.indexOf(WEB_MCP_BRIDGE);
  const uniqueBridge = bridgeIndex >= 0 && html.indexOf(WEB_MCP_BRIDGE, bridgeIndex + WEB_MCP_BRIDGE.length) < 0;
  const isBrandLink = value => /^<link rel="stylesheet" href="\/brand\.css"\s*\/>/.test(value);
  if (tagged.length === 1 && fingerprint(tagged[0][0]) === SEARCH_METADATA) {
    const afterMetadata = head.slice(tagged[0].index + tagged[0][0].length);
    const pinnedWebMcp = uniqueBridge && afterMetadata.startsWith(WEB_MCP_BRIDGE);
    const suffix = pinnedWebMcp ? afterMetadata.slice(WEB_MCP_BRIDGE.length) : afterMetadata;
    if (isBrandLink(suffix)) {
      // The provider can emit the same pinned additions in either order.
      const bridgeBeforeMetadata = uniqueBridge &&
        bridgeIndex + WEB_MCP_BRIDGE.length === tagged[0].index;
      const start = bridgeBeforeMetadata ? bridgeIndex : tagged[0].index;
      html = head.slice(0, start) + suffix + html.slice(headEnd);
    }
  } else if (tagged.length <= 1 && uniqueBridge) {
    // A single changed or absent metadata block is tolerated; repeated blocks are not.
    // Remove only the exact, unique provider script immediately before the brand link.
    const suffix = head.slice(bridgeIndex + WEB_MCP_BRIDGE.length);
    if (isBrandLink(suffix)) html = head.slice(0, bridgeIndex) + suffix + html.slice(headEnd);
  }

  const bodyEnd = html.lastIndexOf('</body>');
  if (bodyEnd < 0) return html;
  // Match only the literal boundaries of the two recorded provider artifacts.
  // Noncanonical HTML is evidence of a difference, not something to sanitize.
  const scriptEnd = '</script>';
  let cursor = bodyEnd;
  const seen = new Set();
  while (cursor > 0) {
    // The edge may emit one line break between consecutive pinned scripts.
    const end = html[cursor - 1] === '\n' ? cursor - 1 : cursor;
    const closeAt = end - scriptEnd.length;
    if (closeAt < 0 || !html.endsWith(scriptEnd, end)) break;
    const start = Math.max(html.lastIndexOf('<script>', closeAt),
      html.lastIndexOf('<script ', closeAt));
    if (start < 0) break;
    const kind = knownTailScript(html.slice(start, end));
    if (!kind) break;
    if (seen.has(kind)) return html;
    seen.add(kind);
    cursor = start;
  }
  if (seen.size) return html.slice(0, cursor) + html.slice(bodyEnd);
  return html;
}
