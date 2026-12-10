import { createHash } from 'node:crypto';

const fingerprint = value => createHash('sha256').update(value).digest('hex');

// Captured from the canonical public edge. Pin the exact allowed transformations
// so a new script, changed tracker, or unknown provider revision still fails proof.
const SEARCH_METADATA = '639006d563b568b62855d199e2afbe9d22158723c87a210109910ab138eaa75a';
const JAVASCRIPT_DETECTION = '94bfedc62ddc47d259f486dd6118ec7729241c031175a6fb90fc7a79dcd5459b';
const WEB_ANALYTICS = 'ed71f4fd0ae8dbcf205622dd60763f666f239245714ffe7bebceec8cbfaf5dda';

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
  if (tagged.length === 1 && fingerprint(tagged[0][0]) === SEARCH_METADATA &&
      /^<link rel="stylesheet" href="\/brand\.css"\s*\/>/.test(head.slice(tagged[0].index + tagged[0][0].length))) {
    html = head.replace(metadata, '') + html.slice(headEnd);
  }

  const bodyEnd = html.lastIndexOf('</body>');
  if (bodyEnd < 0) return html;
  // Discover HTML tags case-insensitively; only the byte-exact pinned provider
  // snippets below may be removed. This comparator never serves sanitized HTML.
  const scripts = [...html.slice(0, bodyEnd).matchAll(/<script\b[^>]*>[\s\S]*?<\/script>/gi)];
  let cursor = bodyEnd;
  const seen = new Set();
  for (let i = scripts.length - 1; i >= 0; i--) {
    const match = scripts[i];
    const gap = html.slice(match.index + match[0].length, cursor);
    if (gap !== '' && !(seen.size === 0 && gap === '\n')) break;
    const kind = knownTailScript(match[0]);
    if (!kind) break;
    if (seen.has(kind)) return html;
    seen.add(kind);
    cursor = match.index;
  }
  if (seen.size) return html.slice(0, cursor) + html.slice(bodyEnd);
  return html;
}
