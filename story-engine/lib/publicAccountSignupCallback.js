import { resolvePublicAuthTarget, verifyPublicAccount } from './publicAccountIdentity.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HANDLE = /^[A-Za-z0-9_-]{43}$/;
const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;

// Signup only. Recovery must have a separate password-reset authorization path.
// Caller owns secure cookie extraction, CSRF protections and generic UI errors.
// No provider credentials, session, or creator authority leave this adapter.
export async function confirmPublicAccountSignup({ store, browserToken, code } = {}, { env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const target = resolvePublicAuthTarget(env);
  if (!target || typeof code !== 'string' || !UUID.test(code) ||
      typeof browserToken !== 'string' || !HANDLE.test(browserToken)) return { confirmed: false };
  let accessToken;
  let confirmed = false;
  try {
    const verifier = store.consume('signup', browserToken);
    if (typeof verifier !== 'string' || !VERIFIER.test(verifier)) return { confirmed: false };
    const response = await fetchImpl(target.origin + '/auth/v1/token?grant_type=pkce', {
      method: 'POST',
      headers: { apikey: target.key, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ auth_code: code, code_verifier: verifier }),
      redirect: 'error',
      signal: AbortSignal.timeout(5000)
    });
    if (!response.ok) return { confirmed: false };
    const issued = await response.json();
    if (typeof issued?.access_token !== 'string' || !issued.access_token ||
        issued.access_token.length > 8192 || /\s/.test(issued.access_token)) return { confirmed: false };
    accessToken = issued.access_token;
    confirmed = Boolean(await verifyPublicAccount(accessToken, { env, fetchImpl }));
  } catch {
    confirmed = false;
  } finally {
    if (accessToken) {
      try {
        const response = await fetchImpl(target.origin + '/auth/v1/logout?scope=local', {
          method: 'POST',
          headers: { apikey: target.key, Authorization: 'Bearer ' + accessToken },
          redirect: 'error',
          signal: AbortSignal.timeout(5000)
        });
        if (!response.ok) confirmed = false;
      } catch { confirmed = false; }
    }
  }
  return { confirmed };
}
