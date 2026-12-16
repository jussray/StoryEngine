// Production convergence witness (never-fail-twice guard, 2026-12-16).
// Hazard: Railway watched-files skip strands docs/CI/test-only merges;
// production lags main silently until a manual "Deploy commit".
// This witness compares production runtime identity vs current main head
// and fails loudly on divergence. It never deploys anything itself.

const SHA_RE = /^[0-9a-f]{40}$/;

export function evaluateConvergence({ mainSha, health, identity }) {
  const expected = String(mainSha || '').trim().toLowerCase();
  if (!SHA_RE.test(expected)) {
    return { converged: false, reason: 'main-sha-invalid', expected: expected || null, observed: null };
  }
  const observed = String(identity?.release_sha || '').trim().toLowerCase() || null;
  if (!identity || !observed) {
    return { converged: false, reason: 'runtime-identity-missing', expected, observed };
  }
  if (health && health.status !== 'ok') {
    return { converged: false, reason: 'health-not-ok', expected, observed };
  }
  if (observed !== expected) {
    return { converged: false, reason: 'production-lags-main', expected, observed };
  }
  return { converged: true, reason: 'converged', expected, observed };
}

export async function runWitness({ origin, mainSha, fetchImpl = fetch }) {
  const base = String(origin || '').replace(/\/+$/, '');
  if (!base) throw new Error('STORYENGINE_PRODUCTION_ORIGIN is required');
  const readJson = async (path) => {
    const res = await fetchImpl(`${base}${path}`, { redirect: 'error', signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(`${path} returned HTTP ${res.status}`);
    return res.json();
  };
  const [health, identity] = await Promise.all([readJson('/healthz'), readJson('/runtime-identity')]);
  return evaluateConvergence({ mainSha, health, identity });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const mainSha = process.env.EXPECTED_MAIN_SHA || process.env.GITHUB_SHA;
  try {
    const verdict = await runWitness({ origin: process.env.STORYENGINE_PRODUCTION_ORIGIN, mainSha });
    console.log(JSON.stringify({ schema: 'juss/storyengine-convergence-witness@v1', ...verdict, observed_at: new Date().toISOString() }));
    if (!verdict.converged) {
      console.error(`::error title=Production convergence::${verdict.reason} expected=${verdict.expected} observed=${verdict.observed}. Production lags main — Railway watched-files skip likely stranded a merge; use Railway "Deploy commit" for main, then re-run production proof.`);
      process.exit(1);
    }
  } catch (error) {
    console.error(`::error title=Production convergence::witness failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
