import {createPublicSignupHandlers, SIGNUP_PAGE, SIGNUP_START, SIGNUP_CONFIRM, SIGNUP_UNAVAILABLE, SIGNUP_COOKIE, SIGNUP_TTL_SECONDS} from '../lib/publicAccountSignup.js';
import { authenticatePublicAccountPassword, requestPublicAccountCode, verifyPublicAccountCode, resolvePublicAuthTarget } from '../lib/publicAccountIdentity.js';
import {createPublicAccountThrottle} from '../lib/publicAccountThrottle.js';
import { json } from '../lib/miniRouter.js';
import {
  authSnapshot,
  carriesExplicitCredentialHeaders,
  clearSessionCookie,
  issueSession,
  publicAccountLocalPreviewEnabled,
  publicAccountLoginEnabled,
  requestSessionToken,
  revokeSession,
  sessionCookie
} from '../lib/securityContext.js';

const LOCAL_LOGIN = '/api/auth/public-account/login';
const REQUEST_CODE = '/api/auth/public-account/request-code';
const VERIFY_CODE = '/api/auth/public-account/verify-code';
const PUBLIC_ACCOUNT_LOGIN_PATHS = new Set([LOCAL_LOGIN, REQUEST_CODE, VERIFY_CODE]);
const PRODUCTION_ORIGIN = 'https://storyengine.jussco.company';
const PUBLIC_HOSTS = new Set(['storyengine.jussco.company','story-engine-production-1e6b.up.railway.app']);

// The provider identity adapter is separately pinned to the canonical
// Supabase project. This gate never trusts caller-supplied tenant/role claims.
export function isPublicAccountFrontdoorRequest(req) {
  const host = String(req.headers?.host || '').toLowerCase();
  return publicAccountLoginEnabled() && Boolean(resolvePublicAuthTarget()) && PUBLIC_HOSTS.has(host);
}

export function isPublicAccountLogin(req, pathname) {
  return req.method === 'POST' && PUBLIC_ACCOUNT_LOGIN_PATHS.has(pathname) &&
    (publicAccountLocalPreviewEnabled() || publicAccountLoginEnabled());
}

export function isLoopbackAccountPreviewRequest(req) {
  return publicAccountLocalPreviewEnabled()
    && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket?.remoteAddress || '')
    && /^(localhost|127\.0\.0\.1|\[::1\])(?::[0-9]{1,5})?$/.test(req.headers?.host || '')
    && !['forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto'].some(
      name => Object.hasOwn(req.headers || {}, name)
    );
}


export function isLocalAccountLogin(req, pathname) {
  return publicAccountLocalPreviewEnabled() && req.method === 'POST' && pathname === LOCAL_LOGIN;
}

export default function authSessionRoutes(router, { authenticate = authenticatePublicAccountPassword, requestCode = requestPublicAccountCode, verifyCode = verifyPublicAccountCode, db, signupOptions = {} } = {}) {
  const signup = createPublicSignupHandlers({...signupOptions,db,writeBrowserToken(res, value) {
    const ttl = value ? SIGNUP_TTL_SECONDS : 0;
    res.setHeader('Set-Cookie', SIGNUP_COOKIE + '=' + value +
      '; Max-Age=' + ttl + '; Path=' + SIGNUP_CONFIRM + '; Secure; HttpOnly; SameSite=Lax');
  }});
  router.get(SIGNUP_PAGE, signup.page);
  router.post(SIGNUP_START, signup.start);
  router.get(SIGNUP_CONFIRM, signup.confirm);
  router.get(SIGNUP_UNAVAILABLE, signup.unavailable);
  const allowAttempt=createPublicAccountThrottle();

  router.post(LOCAL_LOGIN, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const localPreview = publicAccountLocalPreviewEnabled();
    const productionLogin = publicAccountLoginEnabled();
    if (!localPreview && !productionLogin) return json(res, 404, {error:'not_found'});
    const host = req.headers?.host || '';
    const origin = req.headers?.origin || '';
    const jsonContentType = /^application\/json(?:\s*;|$)/i.test(req.headers?.['content-type'] || '');
    const localAllowed = localPreview && isLoopbackAccountPreviewRequest(req) && origin === 'http://' + host;
    const productionAllowed = productionLogin && !localPreview &&
      isPublicAccountFrontdoorRequest(req) && origin === PRODUCTION_ORIGIN &&
      req.headers?.['sec-fetch-site'] === 'same-origin' &&
      !carriesExplicitCredentialHeaders(req);
    if (!jsonContentType || (!localAllowed && !productionAllowed)) {
      return json(res, 403, {error: localPreview ? 'local_account_preview_only' : 'public_account_origin_forbidden'});
    }
    if (!resolvePublicAuthTarget()) return json(res, 503, {error:'public_account_auth_not_configured'});
    if (!allowAttempt(req.body?.email)) return json(res,429,{error:'too_many_attempts'});
    try {
      const identity = await authenticate(req.body?.email, req.body?.password);
      if (!identity) return json(res, 401, {error:'invalid_sign_in'});
      const session = issueSession({...identity, type: localPreview ? 'public_account_local_preview' : 'public_account'});
      res.setHeader('Set-Cookie', sessionCookie(session.token, session.max_age_seconds));
      return json(res, 201, {authenticated:true});
    } catch {
      return json(res, 503, {error:'public_account_auth_unavailable'});
    }
  });


  // Chief pattern: email one-time code, same front-door gates as password login.
  const codeGate = (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const localPreview = publicAccountLocalPreviewEnabled();
    const productionLogin = publicAccountLoginEnabled();
    if (!localPreview && !productionLogin) { json(res, 404, {error:'not_found'}); return false; }
    const host = req.headers?.host || '';
    const origin = req.headers?.origin || '';
    const jsonContentType = /^application\/json(?:\s*;|$)/i.test(req.headers?.['content-type'] || '');
    const localAllowed = localPreview && isLoopbackAccountPreviewRequest(req) && origin === 'http://' + host;
    const productionAllowed = productionLogin && !localPreview &&
      isPublicAccountFrontdoorRequest(req) && origin === PRODUCTION_ORIGIN &&
      req.headers?.['sec-fetch-site'] === 'same-origin' && !carriesExplicitCredentialHeaders(req);
    if (!jsonContentType || (!localAllowed && !productionAllowed)) {
      json(res, 403, {error: localPreview ? 'local_account_preview_only' : 'public_account_origin_forbidden'}); return false;
    }
    if (!resolvePublicAuthTarget()) { json(res, 503, {error:'public_account_auth_not_configured'}); return false; }
    if (!allowAttempt(req.body?.email)) { json(res, 429, {error:'too_many_attempts'}); return false; }
    return true;
  };
  router.post(REQUEST_CODE, async (req, res) => {
    if (!codeGate(req, res)) return;
    // Always 202: never reveal whether the account exists.
    await requestCode(req.body?.email).catch(() => false);
    return json(res, 202, {accepted: true});
  });
  router.post(VERIFY_CODE, async (req, res) => {
    if (!codeGate(req, res)) return;
    try {
      const identity = await verifyCode(req.body?.email, req.body?.code);
      if (!identity) return json(res, 401, {error:'invalid_sign_in'});
      const session = issueSession({...identity, type: publicAccountLocalPreviewEnabled() ? 'public_account_local_preview' : 'public_account'});
      res.setHeader('Set-Cookie', sessionCookie(session.token, session.max_age_seconds));
      // session_id is a non-authorizing receipt already used by /api/auth/me. Never expose the cookie token.
      return json(res, 201, {authenticated:true, session_id:session.session_id});
    } catch { return json(res, 503, {error:'public_account_auth_unavailable'}); }
  });

  router.post('/api/auth/session', (req, res) => {
    if (req.auth?.type === 'session') {
      return json(res, 200, { authenticated: true, session: authSnapshot(req) });
    }

    const session = issueSession(req.auth);
    res.setHeader('Set-Cookie', sessionCookie(session.token, session.max_age_seconds));
    return json(res, 201, {
      authenticated: true,
      session: {
        actor_id: session.actor_id,
        tenant_id: session.tenant_id,
        role: session.role,
        session_id: session.session_id,
        expires_at: session.expires_at
      }
    });
  });

  router.get('/api/auth/me', (req, res) => {
    return json(res, 200, { authenticated: true, session: authSnapshot(req) });
  });

  router.post('/api/auth/logout', (req, res) => {
    const token = requestSessionToken(req);
    if (token) revokeSession(token);
    res.setHeader('Set-Cookie', clearSessionCookie());
    return json(res, 200, { authenticated: false, revoked: Boolean(token) });
  });
}
