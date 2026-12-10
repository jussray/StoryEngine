import { authenticatePublicAccountPassword, resolvePublicAuthTarget } from '../lib/publicAccountIdentity.js';
import { json } from '../lib/miniRouter.js';
import {
  authSnapshot,
  clearSessionCookie,
  issueSession,
  publicAccountLocalPreviewEnabled,
  publicAccountLoginEnabled,
  requestSessionToken,
  revokeSession,
  sessionCookie
} from '../lib/securityContext.js';

const LOCAL_LOGIN = '/api/auth/public-account/login';
const PRODUCTION_ORIGIN = 'https://storyengine.jussco.company';
const PUBLIC_HOSTS = new Set(['storyengine.jussco.company','story-engine-production-1e6b.up.railway.app']);

// The provider identity adapter is separately pinned to the canonical
// Supabase project. This gate never trusts caller-supplied tenant/role claims.
export function isPublicAccountFrontdoorRequest(req) {
  const host = String(req.headers?.host || '').toLowerCase();
  return publicAccountLoginEnabled() && Boolean(resolvePublicAuthTarget()) && PUBLIC_HOSTS.has(host);
}

export function isPublicAccountLogin(req, pathname) {
  return req.method === 'POST' && pathname === LOCAL_LOGIN &&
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

export default function authSessionRoutes(router, { authenticate = authenticatePublicAccountPassword } = {}) {
  let windowStart = 0;
  let attempts = 0;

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
      !Object.hasOwn(req.headers || {}, 'authorization') &&
      !Object.hasOwn(req.headers || {}, 'x-api-key');
    if (!jsonContentType || (!localAllowed && !productionAllowed)) {
      return json(res, 403, {error: localPreview ? 'local_account_preview_only' : 'public_account_origin_forbidden'});
    }
    if (!resolvePublicAuthTarget()) return json(res, 503, {error:'public_account_auth_not_configured'});
    const now = Date.now();
    if (now - windowStart >= 60_000) { windowStart = now; attempts = 0; }
    if (++attempts > 12) return json(res, 429, {error:'too_many_attempts'});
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
