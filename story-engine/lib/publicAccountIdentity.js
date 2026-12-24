import { randomBytes, createHash } from 'node:crypto';

// Server-only account identity adapter. Never accepts caller-supplied roles or tenant claims.
const PROJECT_REF = 'iuxworqsqnyilbxrfctv';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function resolvePublicAuthTarget(env = process.env) {
  const ref = String(env.STORYENGINE_SUPABASE_PROJECT_REF || '').trim();
  const url = String(env.SUPABASE_URL || '').trim();
  const key = String(env.STORYENGINE_SUPABASE_PUBLISHABLE_KEY || '').trim();
  if (ref !== PROJECT_REF || !/^sb_publishable_[A-Za-z0-9_-]+$/.test(key)) return null;
  const origin = `https://${ref}.supabase.co`;
  if (url !== origin && url !== origin + '/') return null;
  return {origin, key};
}

async function readConfirmedUser(accessToken, target, fetchImpl) {
  if (!target || typeof accessToken !== 'string' || !accessToken || accessToken.length > 8192 || /\s/.test(accessToken)) return null;
  try {
    const response = await fetchImpl(target.origin + '/auth/v1/user', {
      method: 'GET',
      headers: {apikey: target.key, Authorization: 'Bearer ' + accessToken, Accept:'application/json'},
      redirect: 'error',
      signal: AbortSignal.timeout(5000)
    });
    if (!response.ok) return null;
    const user = await response.json();
    if (!user || typeof user.id !== 'string' || !UUID.test(user.id) ||
        user.is_anonymous !== false || typeof user.email_confirmed_at !== 'string' ||
        !Number.isFinite(Date.parse(user.email_confirmed_at))) return null;
    return user;
  } catch {
    // Provider details, access tokens and personal information must not enter logs.
    return null;
  }
}

function creatorIdentity(user) {
  const identity = 'supabase:' + user.id.toLowerCase();
  return {actor_id: identity, tenant_id: identity, role:'creator', principal_type:'human', workspace_ids:[]};
}

export async function verifyPublicAccount(accessToken, {env = process.env, fetchImpl = globalThis.fetch} = {}) {
  const user = await readConfirmedUser(accessToken, resolvePublicAuthTarget(env), fetchImpl);
  return user ? creatorIdentity(user) : null;
}

// Server-only password exchange. Session issuance, request limits, and MFA are
// separate route responsibilities; this adapter never returns provider tokens.
export function normalizePublicAccountLoginEmail(email) {
  if (typeof email !== 'string') return null;
  const address = email.trim();
  return address.length <= 254 && /^[^\s@]+@[^\s@]+$/.test(address) ? address : null;
}

// A confirmed token alone is not an account match for an email-bound exchange.
function matchesRequestedEmail(user, address) {
  const providerEmail = normalizePublicAccountLoginEmail(user?.email);
  return providerEmail !== null && providerEmail.toLowerCase() === address.toLowerCase();
}

export async function authenticatePublicAccountPassword(email, password, {env = process.env, fetchImpl = globalThis.fetch} = {}) {
  const target = resolvePublicAuthTarget(env);
  const address = normalizePublicAccountLoginEmail(email);
  if (!target || !address || typeof password !== 'string' || !password || Buffer.byteLength(password, 'utf8') > 1024) return null;
  let accessToken;
  let identity = null;
  try {
    const response = await fetchImpl(target.origin + '/auth/v1/token?grant_type=password', {
      method: 'POST',
      headers: {apikey: target.key, 'Content-Type': 'application/json', Accept: 'application/json'},
      body: JSON.stringify({email: address, password}),
      redirect: 'error',
      signal: AbortSignal.timeout(5000)
    });
    if (!response.ok) return null;
    const issued = await response.json();
    if (typeof issued?.access_token !== 'string' || !issued.access_token || issued.access_token.length > 8192 || /\s/.test(issued.access_token)) return null;
    accessToken = issued.access_token;
    const user = await readConfirmedUser(accessToken, target, fetchImpl);
    // Do not exchange a password-only login for a local identity if the
    // provider reports additional factors; that requires a separate flow.
    if (!user || !matchesRequestedEmail(user, address) || (user.factors !== undefined && (!Array.isArray(user.factors) || user.factors.length !== 0))) return null;
    identity = creatorIdentity(user);
  } catch {
    identity = null;
  } finally {
    // The upstream session is used only to verify identity, not to authorize
    // application requests. Close this session without affecting other devices.
    if (accessToken) {
      try {
        const cleanup = await fetchImpl(target.origin + '/auth/v1/logout?scope=local', {
          method: 'POST',
          headers: {apikey: target.key, Authorization: 'Bearer ' + accessToken},
          redirect: 'error',
          signal: AbortSignal.timeout(5000)
        });
        if (!cleanup.ok) identity = null;
      } catch { identity = null; }
    }
  }
  return identity;
}

// Transport preparation only: the caller must bind the verifier to an
// expiring server-side transaction and complete the verified callback before
// exposing either flow. Never log the request body or verifier.
export function preparePublicAccountEmailRequest(flow, input, {env = process.env} = {}) {
  const target = resolvePublicAuthTarget(env);
  if (!target || !['signup','recovery'].includes(flow) || typeof input?.email !== 'string') return null;
  const email = input.email.trim();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  if (flow === 'signup' && (typeof input.password !== 'string' || !input.password || Buffer.byteLength(input.password, 'utf8') > 1024)) return null;
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const url = new URL(flow === 'signup' ? '/auth/v1/signup' : '/auth/v1/recover', target.origin);
  url.searchParams.set('redirect_to', flow === 'signup'
    ? 'https://storyengine.jussco.company/auth/confirm'
    : 'https://storyengine.jussco.company/auth/reset');
  const body = {email, code_challenge:challenge, code_challenge_method:'s256'};
  if (flow === 'signup') body.password = input.password;
  return {url:url.toString(),body,verifier};
}

// Chief login pattern (Ray-verified in production): email one-time code.
// Request never creates an account on the login path; verify exchanges the
// code server-side and only a confirmed, non-anonymous user gets identity.
export async function requestPublicAccountCode(email, {env = process.env, fetchImpl = globalThis.fetch} = {}) {
  const target = resolvePublicAuthTarget(env);
  const address = normalizePublicAccountLoginEmail(email);
  if (!target || !address) return false;
  try {
    const response = await fetchImpl(target.origin + '/auth/v1/otp', {
      method: 'POST',
      headers: {apikey: target.key, 'Content-Type': 'application/json', Accept: 'application/json'},
      body: JSON.stringify({email: address, create_user: false}),
      redirect: 'error', signal: AbortSignal.timeout(5000)
    });
    return response.ok;
  } catch { return false; }
}

export async function verifyPublicAccountCode(email, code, {env = process.env, fetchImpl = globalThis.fetch} = {}) {
  const target = resolvePublicAuthTarget(env);
  const address = normalizePublicAccountLoginEmail(email);
  if (!target || !address || typeof code !== 'string' || !/^\d{6,8}$/.test(code)) return null;
  let accessToken;
  let identity = null;
  try {
    const response = await fetchImpl(target.origin + '/auth/v1/verify', {
      method: 'POST',
      headers: {apikey: target.key, 'Content-Type': 'application/json', Accept: 'application/json'},
      body: JSON.stringify({email: address, token: code, type: 'email'}),
      redirect: 'error', signal: AbortSignal.timeout(5000)
    });
    if (!response.ok) return null;
    const issued = await response.json();
    if (typeof issued?.access_token !== 'string' || !issued.access_token || issued.access_token.length > 8192 || /\s/.test(issued.access_token)) return null;
    accessToken = issued.access_token;
    const user = await readConfirmedUser(accessToken, target, fetchImpl);
    // Match the password flow: a provider MFA factor requires a separate verified flow.
    if (!user || !matchesRequestedEmail(user, address) || (user.factors !== undefined && (!Array.isArray(user.factors) || user.factors.length !== 0))) return null;
    identity = creatorIdentity(user);
  } catch {
    identity = null;
  } finally {
    // Never retain the temporary upstream session or issue a local identity
    // if its scoped cleanup fails; this must not sign out other devices.
    if (accessToken) {
      try {
        const cleanup = await fetchImpl(target.origin + '/auth/v1/logout?scope=local', {
          method: 'POST',
          headers: {apikey: target.key, Authorization: 'Bearer ' + accessToken},
          redirect: 'error',
          signal: AbortSignal.timeout(5000)
        });
        if (!cleanup.ok) identity = null;
      } catch { identity = null; }
    }
  }
  return identity;
}
