import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Guards the HSTS fix: the origin server must emit its own
// Strict-Transport-Security with a non-zero max-age on every header path.
// (Live regression, 2026-12-02: storyengine.jussco.company served
// "Strict-Transport-Security: max-age=0; includeSubDomains; preload" because
// the origin sent no HSTS at all and the Cloudflare zone security_header
// setting supplied max-age=0. An origin header takes precedence, so the
// origin must always send a real one.)

const EXPECTED = 'max-age=31536000; includeSubDomains';

function hstsValues(source) {
  return [...source.matchAll(/setHeader\('Strict-Transport-Security',\s*'([^']+)'\)/g)].map((m) => m[1]);
}

function functionBody(source, signature) {
  const start = source.indexOf(signature);
  assert.notEqual(start, -1, `missing function: ${signature}`);
  const rest = source.slice(start);
  const nextFunction = rest.indexOf('\nfunction ', 1);
  return nextFunction === -1 ? rest : rest.slice(0, nextFunction);
}

function assertRealHsts(value, where) {
  const maxAge = Number(/max-age=(\d+)/.exec(value)?.[1]);
  assert.ok(Number.isInteger(maxAge) && maxAge >= 2592000, `${where}: HSTS max-age must be at least 2592000, got: ${value}`);
}

test('server.js public security headers include real HSTS', () => {
  const server = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
  const values = hstsValues(functionBody(server, 'function setPublicSecurityHeaders'));
  assert.deepEqual(values, [EXPECTED]);
  assertRealHsts(values[0], 'setPublicSecurityHeaders');
});

test('server.js static file responses include real HSTS', () => {
  const server = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
  const values = hstsValues(functionBody(server, 'function serveStatic'));
  assert.deepEqual(values, [EXPECTED]);
  assertRealHsts(values[0], 'serveStatic');
});

test('lib/securityContext.js request context HSTS matches server.js', () => {
  const context = readFileSync(new URL('../lib/securityContext.js', import.meta.url), 'utf8');
  const values = hstsValues(functionBody(context, 'export function requestContext'));
  assert.deepEqual(values, [EXPECTED]);
  assertRealHsts(values[0], 'requestContext');
});
