import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import worker, { rateLimitKey } from '../cloudflare-frontdoor/worker.js';

const ORIGINAL_FETCH = globalThis.fetch;

function allowLimiter(onKey = () => {}) {
  return {
    async limit({ key }) {
      onKey(key);
      return { success: true };
    }
  };
}

test.afterEach(() => {
  globalThis.fetch = ORIGINAL_FETCH;
});

test('fails closed when no runtime origin is configured', async () => {
  let called = false;
  globalThis.fetch = async () => {
    called = true;
    return new Response('unexpected');
  };

  const response = await worker.fetch(new Request('https://storyengine.example/'), {});
  assert.equal(response.status, 503);
  assert.equal(called, false);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('x-storyengine-edge'), 'runtime-unavailable');
});

test('fails closed when an API request has no rate-limit binding', async () => {
  let called = false;
  globalThis.fetch = async () => {
    called = true;
    return new Response('unexpected');
  };

  const response = await worker.fetch(new Request('https://storyengine.example/api/auth/me'), {
    STORYENGINE_RUNTIME_ORIGIN: 'https://runtime.storyengine.example'
  });
  assert.equal(response.status, 503);
  assert.equal(called, false);
  assert.equal(response.headers.get('x-storyengine-edge'), 'rate-limit-unavailable');
});

test('proxies the complete path and session cookie to the L99 runtime', async () => {
  globalThis.fetch = async request => new Response(JSON.stringify({
    url: request.url,
    method: request.method,
    cookie: request.headers.get('cookie')
  }), { status: 200, headers: { 'content-type': 'application/json' } });

  const request = new Request('https://storyengine.example/api/auth/me?proof=1', {
    headers: { cookie: 'l99_session=receipt' }
  });
  const response = await worker.fetch(request, {
    STORYENGINE_RUNTIME_ORIGIN: 'https://runtime.storyengine.example',
    STORYENGINE_API_RATE_LIMITER: allowLimiter()
  });
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.equal(payload.url, 'https://runtime.storyengine.example/api/auth/me?proof=1');
  assert.equal(payload.method, 'GET');
  assert.equal(payload.cookie, 'l99_session=receipt');
});

test('rate limit blocks API requests before the runtime is called', async () => {
  let called = false;
  globalThis.fetch = async () => {
    called = true;
    return new Response('unexpected');
  };

  const response = await worker.fetch(new Request('https://storyengine.example/api/stories', {
    headers: { authorization: 'Bearer scoped-secret' }
  }), {
    STORYENGINE_RUNTIME_ORIGIN: 'https://runtime.storyengine.example',
    STORYENGINE_API_RATE_LIMITER: {
      async limit() {
        return { success: false };
      }
    }
  });

  assert.equal(response.status, 429);
  assert.equal(called, false);
  assert.equal(response.headers.get('retry-after'), '60');
  assert.equal(response.headers.get('x-storyengine-edge'), 'rate-limited');
});

test('rate-limit keys are stable hashes and never expose session or auth material', async () => {
  const sessionRequest = new Request('https://storyengine.example/api/stories', {
    headers: { cookie: 'l99_session=session-secret; theme=dark' }
  });
  const authRequest = new Request('https://storyengine.example/api/stories', {
    headers: { authorization: 'Bearer auth-secret' }
  });

  const sessionKey = await rateLimitKey(sessionRequest);
  const repeatedSessionKey = await rateLimitKey(sessionRequest);
  const authKey = await rateLimitKey(authRequest);

  assert.equal(sessionKey, repeatedSessionKey);
  assert.match(sessionKey, /^[0-9a-f]{64}$/);
  assert.match(authKey, /^[0-9a-f]{64}$/);
  assert.notEqual(sessionKey, authKey);
  assert.equal(sessionKey.includes('session-secret'), false);
  assert.equal(authKey.includes('auth-secret'), false);
});

test('rejects insecure, credentialed, or pathed runtime origins', async () => {
  for (const origin of [
    'http://runtime.storyengine.example',
    'https://user:pass@runtime.storyengine.example',
    'https://runtime.storyengine.example/app',
    'not a url'
  ]) {
    const response = await worker.fetch(new Request('https://storyengine.example/healthz'), {
      STORYENGINE_RUNTIME_ORIGIN: origin
    });
    assert.equal(response.status, 503, origin);
  }
});

test('returns 502 when the runtime cannot be reached', async () => {
  globalThis.fetch = async () => { throw new Error('connect ECONNREFUSED'); };
  const response = await worker.fetch(new Request('https://storyengine.example/'), {
    STORYENGINE_RUNTIME_ORIGIN: 'https://runtime.storyengine.example'
  });
  assert.equal(response.status, 502);
});

test('wrangler config deploys the front door only with a first-class API rate-limit binding', () => {
  const raw = readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8');
  const config = JSON.parse(raw.replace(/^\s*\/\/.*$/gm, ''));
  assert.equal(config.name, 'storyengine');
  assert.equal(config.main, './cloudflare-frontdoor/worker.js');
  assert.equal(config.assets, undefined);
  assert.equal(config.site, undefined);
  assert.deepEqual(config.ratelimits, [{
    name: 'STORYENGINE_API_RATE_LIMITER',
    namespace_id: '1292370402',
    simple: { limit: 120, period: 60 }
  }]);
});

test('public canonical origin and stateful runtime origin remain distinct', () => {
  const raw = readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8');
  const config = JSON.parse(raw.replace(/^\s*\/\/.*$/gm, ''));
  const authority = JSON.parse(readFileSync(new URL('../config/domain-authority.json', import.meta.url), 'utf8'));
  assert.equal(authority.mode, 'production');
  assert.equal(authority.productionOrigin, 'https://storyengine.jussco.company');
  assert.equal(config.vars.STORYENGINE_RUNTIME_ORIGIN, authority.runtimeOrigin);
  assert.notEqual(authority.productionOrigin, authority.runtimeOrigin);
  for (const origin of [authority.productionOrigin, authority.runtimeOrigin]) {
    assert.equal(new URL(origin).protocol, 'https:');
    assert.equal(new URL(origin).origin, origin);
  }
});

test('manual front-door proof defaults to runtime-equivalence mode', () => {
  const workflow = readFileSync(new URL('../../.github/workflows/cloudflare-frontdoor-proof.yml', import.meta.url), 'utf8');
  assert.match(workflow, /expected_runtime_sha:\s*\n\s+description:.*\n\s+required: false\s*\n\s+type: string/);
  assert.match(workflow, /Resolve runtime-equivalent Railway release[\s\S]*?if: env\.EXPECTED_RUNTIME_SHA == ''/);
});

test('protocol-relative paths stay on the runtime origin and keep no foreign host', async () => {
  let upstream = null;
  globalThis.fetch = async (request) => {
    upstream = request.url;
    return new Response('ok');
  };
  const response = await worker.fetch(new Request('https://storyengine.example//attacker.example/collect?x=1', {
    headers: { cookie: 'l99_session=receipt' }
  }), {
    STORYENGINE_RUNTIME_ORIGIN: 'https://runtime.storyengine.example',
    STORYENGINE_API_RATE_LIMITER: allowLimiter()
  });

  assert.equal(response.status, 200);
  assert.equal(new URL(upstream).origin, 'https://runtime.storyengine.example');
  assert.equal(new URL(upstream).pathname, '//attacker.example/collect');
  assert.equal(new URL(upstream).search, '?x=1');
});

test('rotating session or bearer values cannot evade the per-IP rate limit', async () => {
  const counts = new Map();
  const limiter = {
    async limit({ key }) {
      const next = (counts.get(key) || 0) + 1;
      counts.set(key, next);
      return { success: next <= 120 };
    }
  };
  globalThis.fetch = async () => new Response('ok');

  const statuses = [];
  for (let i = 0; i < 130; i += 1) {
    const response = await worker.fetch(new Request('https://storyengine.example/api/stories', {
      headers: { cookie: `l99_session=rotating-${i}`, 'cf-connecting-ip': '203.0.113.7' }
    }), {
      STORYENGINE_RUNTIME_ORIGIN: 'https://runtime.storyengine.example',
      STORYENGINE_API_RATE_LIMITER: limiter
    });
    statuses.push(response.status);
  }

  assert.equal(statuses.filter(status => status === 200).length, 120);
  assert.equal(statuses.filter(status => status === 429).length, 10);
  // One shared IP bucket plus one session bucket per request that passed the IP check.
  assert.equal(counts.size, 121);
});

test('a throwing rate limiter fails closed without calling the runtime', async () => {
  let called = false;
  globalThis.fetch = async () => {
    called = true;
    return new Response('unexpected');
  };
  const response = await worker.fetch(new Request('https://storyengine.example/api/stories'), {
    STORYENGINE_RUNTIME_ORIGIN: 'https://runtime.storyengine.example',
    STORYENGINE_API_RATE_LIMITER: {
      async limit() {
        throw new Error('limiter offline');
      }
    }
  });

  assert.equal(response.status, 503);
  assert.equal(called, false);
  assert.equal(response.headers.get('x-storyengine-edge'), 'rate-limit-unavailable');
});

test('preview runtime origin is explicitly empty and fails closed', async () => {
  const raw = readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8');
  const config = JSON.parse(raw.replace(/^\s*\/\/.*$/gm, ''));
  assert.equal(config.previews?.vars?.STORYENGINE_RUNTIME_ORIGIN, '');
  const previewLimiter = config.previews?.ratelimits?.find(binding => binding.name === 'STORYENGINE_API_RATE_LIMITER');
  const productionLimiter = config.ratelimits?.find(binding => binding.name === 'STORYENGINE_API_RATE_LIMITER');
  assert.ok(previewLimiter, 'Preview must have a rate-limit binding');
  assert.ok(productionLimiter, 'Production must have a rate-limit binding');
  assert.notEqual(previewLimiter.namespace_id, productionLimiter.namespace_id);

  let forwarded = false;
  globalThis.fetch = async () => {
    forwarded = true;
    return new Response('unexpected');
  };
  const response = await worker.fetch(new Request('https://storyengine.example/'), {
    STORYENGINE_RUNTIME_ORIGIN: config.previews.vars.STORYENGINE_RUNTIME_ORIGIN
  });
  assert.equal(response.status, 503);
  assert.equal(response.headers.get('x-storyengine-edge'), 'runtime-unavailable');
  assert.equal(forwarded, false);
});

test('scheduled cron tick is a recorded no-op that never reaches the runtime', async () => {
  const originalFetch = globalThis.fetch;
  const originalLog = console.log;
  const logs = [];
  let fetched = false;
  try {
    globalThis.fetch = async () => { fetched = true; throw new Error('unexpected runtime call'); };
    console.log = line => logs.push(line);
    await worker.scheduled({ cron: '0 */1 * * *', scheduledTime: 1793130000000 }, {}, {});
    assert.equal(fetched, false);
    assert.deepEqual(logs.map(JSON.parse), [{ event: 'storyengine.cron.noop', cron: '0 */1 * * *', scheduledTime: 1793130000000 }]);
  } finally {
    globalThis.fetch = originalFetch;
    console.log = originalLog;
  }
});


test('reserved invalid runtime origins fail closed before outbound fetch', async () => {
  let calls = 0;
  globalThis.fetch = async () => { calls += 1; return new Response('unexpected'); };
  for (const origin of ['https://invalid', 'https://preview-disabled.invalid', 'https://preview-disabled.invalid.']) {
    const response = await worker.fetch(new Request('https://storyengine.example/healthz'), {
      STORYENGINE_RUNTIME_ORIGIN: origin
    });
    assert.equal(response.status, 503, origin);
    assert.equal(response.headers.get('x-storyengine-edge'), 'runtime-unavailable');
  }
  assert.equal(calls, 0);
});
