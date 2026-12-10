// lib/securityContext.js

import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { json } from './miniRouter.js';

const ROLE_ORDER = Object.freeze({ viewer: 10, creator: 20, editor: 30, reviewer: 40, release_manager: 50, administrator: 60 });
const PRINCIPAL_TYPES = new Set(['human', 'agent', 'service', 'system', 'unknown']);
const SESSION_COOKIE_NAME = 'l99_session';
const DEFAULT_SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const MAX_SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const ADMIN_CONTROL_ROOM_ENDPOINTS = new Set([
  'GET /api/control-room/operator',
  'GET /api/control-room/operator/options',
  'POST /api/control-room/operator/evaluate-cost',
  'GET /api/control-room/operator/alerts',
  'GET /api/control-room/founder',
  'GET /api/control-room/founder/options',
  'POST /api/control-room/founder/evaluate-cost',
  'GET /api/control-room/founder/alerts'
]);

let registryCache = null;
let registryCacheSource = null;
const sessions = new Map();
const canonAuthorityGrants = new WeakSet();
const canonAuthorityGrantSessions = new WeakMap();
const consumedCanonAuthorityGrants = new WeakSet();
let sessionDb = null;

function sessionTokenHash(token) {
  return createHash('sha256').update(token).digest('hex');
}

// Persist session authority on the existing mounted SQLite database.
// Only the digest of the opaque cookie is stored, never the bearer token.
export function configureSessionStore(db) {
  if (!db || typeof db.prepare !== 'function' || typeof db.exec !== 'function') {
    throw new TypeError('Session store requires a SQLite connection.');
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS auth_sessions (
      token_hash TEXT PRIMARY KEY,
      session_id TEXT NOT NULL UNIQUE,
      actor_id TEXT NOT NULL,
      tenant_id TEXT NOT NULL,
      role TEXT NOT NULL,
      workspace_ids_json TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_auth_sessions_expires_at
      ON auth_sessions(expires_at);
  `);
  const columns = new Set(db.prepare('PRAGMA table_info(auth_sessions)').all().map(row => row.name));
  for (const [name, definition] of [
    ['principal_type', "TEXT NOT NULL DEFAULT 'unknown'"],
    ['credential_type', "TEXT NOT NULL DEFAULT 'unknown'"],
    ['credential_fingerprint', 'TEXT']
  ]) {
    if (!columns.has(name)) db.exec(`ALTER TABLE auth_sessions ADD COLUMN ${name} ${definition}`);
  }
  sessionDb = db;
  sessions.clear();
}


function safeEqual(left, right) {
  const a = Buffer.from(String(left || ''));
  const b = Buffer.from(String(right || ''));
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function credentialFingerprint(value) {
  return createHash('sha256').update(String(value || '')).digest('hex');
}

function normalizePrincipalType(value) {
  const normalized = String(value || 'unknown').trim().toLowerCase();
  return PRINCIPAL_TYPES.has(normalized) ? normalized : 'unknown';
}

function parseKeyRegistry(raw = String(process.env.L99_API_KEYS_JSON || '').trim()) {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) throw new Error('L99_API_KEYS_JSON must be a JSON array.');
    return parsed.map(item => ({
      key: String(item.key || '').trim(),
      actor_id: String(item.actor_id || item.user_id || '').trim(),
      tenant_id: String(item.tenant_id || '').trim(),
      role: String(item.role || 'viewer').trim(),
      principal_type: normalizePrincipalType(item.principal_type),
      workspace_ids: Array.isArray(item.workspace_ids) ? item.workspace_ids.map(String) : ['*']
    })).filter(item => item.key && item.actor_id && item.tenant_id && ROLE_ORDER[item.role]);
  } catch (error) {
    throw new Error(`Invalid L99_API_KEYS_JSON: ${error.message}`);
  }
}

function keyRegistry() {
  const raw = String(process.env.L99_API_KEYS_JSON || '').trim();
  if (registryCache && registryCacheSource === raw) return registryCache;
  registryCache = parseKeyRegistry(raw);
  registryCacheSource = raw;
  return registryCache;
}

function explicitCredential(req) {
  const direct = req.headers?.['x-api-key'];
  if (typeof direct === 'string' && direct.trim()) return direct.trim();
  const authorization = req.headers?.authorization;
  if (typeof authorization === 'string') {
    const match = authorization.match(/^Bearer\s+(.+)$/i);
    if (match) return match[1].trim();
  }
  return '';
}

function parseCookies(raw = '') {
  const cookies = {};
  for (const part of String(raw || '').split(';')) {
    const index = part.indexOf('=');
    if (index < 1) continue;
    const key = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (!key) continue;
    try { cookies[key] = decodeURIComponent(value); } catch { cookies[key] = value; }
  }
  return cookies;
}

export function requestSessionToken(req) {
  return parseCookies(req.headers?.cookie || '')[SESSION_COOKIE_NAME] || '';
}

// The security module is the single owner of bootstrap credential headers.
// Public account routes must not inspect or exchange them themselves.
export function carriesExplicitCredentialHeaders(req) {
  return ['authorization', 'x-api-key'].some(name => Object.hasOwn(req.headers || {}, name));
}

function legacyIdentity(key) {
  const configured = String(process.env.API_KEY || '').trim();
  const allowLegacy = process.env.NODE_ENV !== 'production' || process.env.ALLOW_LEGACY_API_KEY === 'true';
  if (!allowLegacy || !configured || !safeEqual(key, configured)) return null;
  return {
    type: 'legacy_api_key',
    actor_id: 'legacy-founder',
    tenant_id: 'founder',
    role: 'administrator',
    principal_type: 'unknown',
    workspace_ids: ['*']
  };
}

function resolveExplicitIdentity(key) {
  const registry = keyRegistry();
  for (const item of registry) {
    if (safeEqual(key, item.key)) {
      return {
        type: 'scoped_api_key',
        ...item,
        key: undefined,
        credential_fingerprint: credentialFingerprint(key)
      };
    }
  }
  return legacyIdentity(key);
}

function sessionTtlMs() {
  const configured = Number(process.env.L99_SESSION_TTL_MS || DEFAULT_SESSION_TTL_MS);
  if (!Number.isFinite(configured) || configured < 60_000) return DEFAULT_SESSION_TTL_MS;
  return Math.min(Math.floor(configured), MAX_SESSION_TTL_MS);
}

function sameWorkspaceSet(left = [], right = []) {
  const a = [...left].map(String).sort();
  const b = [...right].map(String).sort();
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

export function publicAccountLocalPreviewEnabled() {
  return ['development', 'test'].includes(process.env.NODE_ENV)
    && process.env.STORYENGINE_PUBLIC_AUTH_LOCAL_PREVIEW === 'true';
}

// Opt-in is distinct from the local-only credential preview. Environment
// configuration alone never establishes provider/project authorization.
export function publicAccountLoginEnabled() {
  return process.env.NODE_ENV === 'production'
    && process.env.STORYENGINE_PUBLIC_ACCOUNT_LOGIN === 'enabled';
}

function scopedCredentialStillAuthorizes(session) {
  if (session.credential_type === 'public_account_local_preview') return publicAccountLocalPreviewEnabled();
  if (session.credential_type === 'public_account') return publicAccountLoginEnabled();
  if (session.credential_type !== 'scoped_api_key') return true;
  if (!session.credential_fingerprint) return false;

  const current = keyRegistry().find(item => credentialFingerprint(item.key) === session.credential_fingerprint);
  if (!current) return false;
  return current.actor_id === session.actor_id
    && current.tenant_id === session.tenant_id
    && current.role === session.role
    && current.principal_type === session.principal_type
    && sameWorkspaceSet(current.workspace_ids, session.workspace_ids);
}

function resolveSessionIdentity(token) {
  if (!token || (!sessionDb && process.env.NODE_ENV === 'production')) return null;
  const tokenHash = sessionDb ? sessionTokenHash(token) : null;
  const session = sessionDb
    ? sessionDb.prepare('SELECT * FROM auth_sessions WHERE token_hash = ?').get(tokenHash)
    : sessions.get(token);
  if (!session) return null;
  let workspaceIds;
  try {
    workspaceIds = sessionDb ? JSON.parse(session.workspace_ids_json) : session.workspace_ids;
  } catch { return null; }
  if (!Array.isArray(workspaceIds) || !workspaceIds.every(id => typeof id === 'string') || !ROLE_ORDER[session.role]) {
    return null;
  }
  const authority = { ...session, workspace_ids: workspaceIds,
    principal_type: normalizePrincipalType(session.principal_type) };
  if (session.expires_at <= Date.now() || !scopedCredentialStillAuthorizes(authority)) {
    if (sessionDb) sessionDb.prepare('DELETE FROM auth_sessions WHERE token_hash = ?').run(tokenHash);
    else sessions.delete(token);
    return null;
  }
  return {
    type: 'session',
    actor_id: session.actor_id,
    tenant_id: session.tenant_id,
    role: session.role,
    principal_type: normalizePrincipalType(session.principal_type),
    workspace_ids: [...workspaceIds],
    session_id: session.session_id,
    expires_at: session.expires_at,
    credential_type: session.credential_type
  };
}

export function resolveRequestIdentity(req) {
  const explicit = explicitCredential(req);
  if (explicit) return resolveExplicitIdentity(explicit);
  return resolveSessionIdentity(requestSessionToken(req));
}

export function roleAtLeast(identity, role) {
  return (ROLE_ORDER[identity?.role] || 0) >= (ROLE_ORDER[role] || Infinity);
}

export function issueSession(identity) {
  if (!identity?.actor_id || !identity?.tenant_id || !ROLE_ORDER[identity?.role]) {
    throw new Error('Cannot issue a session without a valid authenticated identity.');
  }
  if (!sessionDb && process.env.NODE_ENV === 'production') {
    throw new Error('Production session persistence is not configured.');
  }
  const isLocalPreview = identity.type === 'public_account_local_preview';
  const isPublicAccount = identity.type === 'public_account';
  if (isLocalPreview && !publicAccountLocalPreviewEnabled()) throw new Error('Local account preview is disabled.');
  if (isPublicAccount && !publicAccountLoginEnabled()) throw new Error('Public account login is disabled.');
  const token = randomBytes(32).toString('base64url');
  const ttlMs = isLocalPreview || isPublicAccount ? Math.min(sessionTtlMs(), 15 * 60_000) : sessionTtlMs();
  const now = Date.now();
  const record = {
    session_id: `session_${randomUUID()}`,
    actor_id: String(identity.actor_id),
    tenant_id: String(identity.tenant_id),
    role: String(identity.role),
    principal_type: normalizePrincipalType(identity.principal_type),
    workspace_ids: Array.isArray(identity.workspace_ids) ? identity.workspace_ids.map(String) : [],
    credential_type: String(identity.type || 'unknown'),
    credential_fingerprint: identity.credential_fingerprint ? String(identity.credential_fingerprint) : null,
    created_at: now,
    expires_at: now + ttlMs
  };
  if (sessionDb) {
    sessionDb.prepare(`
      INSERT INTO auth_sessions (
        token_hash, session_id, actor_id, tenant_id, role, principal_type, workspace_ids_json,
        credential_type, credential_fingerprint, created_at, expires_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(sessionTokenHash(token), record.session_id, record.actor_id, record.tenant_id,
      record.role, record.principal_type, JSON.stringify(record.workspace_ids),
      record.credential_type, record.credential_fingerprint, record.created_at, record.expires_at);
  } else {
    sessions.set(token, record);
  }
  return { token, ...record, max_age_seconds: Math.floor(ttlMs / 1000) };
}

export function revokeSession(token) {
  if (!token || (!sessionDb && process.env.NODE_ENV === 'production')) return false;
  if (sessionDb) {
    return sessionDb.prepare('DELETE FROM auth_sessions WHERE token_hash = ?').run(sessionTokenHash(token)).changes > 0;
  }
  return sessions.delete(token);
}

export function sessionCookie(token, maxAgeSeconds) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${Math.max(0, Number(maxAgeSeconds) || 0)}${secure}`;
}

export function clearSessionCookie() {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  return `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure}`;
}

export function requestContext(req, res, next) {
  const requestId = String(req.headers?.['x-request-id'] || randomUUID());
  req.request_id = requestId;
  res.setHeader('X-Request-Id', requestId);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://api.fontshare.com; font-src 'self' https://fonts.gstatic.com https://cdn.fontshare.com; script-src 'self' 'unsafe-inline' https://unpkg.com; img-src 'self' data:; connect-src 'self'");
  return next();
}

export function requireAuth(req, res, next) {
  if (req.method === 'OPTIONS') return next();

  let identity;
  try {
    identity = resolveRequestIdentity(req);
  } catch (error) {
    return json(res, 503, { error: 'auth_registry_invalid', message: error.message, request_id: req.request_id });
  }
  if (!identity) return json(res, 401, { error: 'unauthorized', request_id: req.request_id });
  if (identity.credential_type === 'public_account_local_preview') {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    if (!(req.method === 'GET' && pathname === '/api/auth/me') &&
        !(req.method === 'POST' && pathname === '/api/auth/logout')) {
      return json(res, 403, { error: 'local_account_preview_only', request_id: req.request_id });
    }
  }

  req.auth = identity;
  return next();
}

export function requireRole(...allowedRoles) {
  const minimum = Math.min(...allowedRoles.map(role => ROLE_ORDER[role] || Infinity));
  return (req, res, next) => {
    const score = ROLE_ORDER[req.auth?.role] || 0;
    if (score < minimum) {
      return json(res, 403, { error: 'forbidden', required_roles: allowedRoles, actor_role: req.auth?.role || null, request_id: req.request_id });
    }
    return next();
  };
}

export function requireHumanAuthority(req, res) {
  const humanSession = req.auth?.type === 'session' && req.auth?.principal_type === 'human';
  if (humanSession) return true;
  json(res, 403, {
    error: 'human_authority_required',
    auth_type: req.auth?.type || null,
    principal_type: req.auth?.principal_type || 'unknown',
    request_id: req.request_id || null
  });
  return false;
}

export function issueCanonAuthorityGrant(req, workspaceId) {
  const normalizedWorkspace = String(workspaceId || '').trim();
  if (!normalizedWorkspace) throw new Error('workspace_id is required for canon authority.');

  const token = requestSessionToken(req);
  const identity = resolveSessionIdentity(token);
  if (!identity || identity.type !== 'session' || identity.principal_type !== 'human') {
    throw new Error('Canon authority requires a live authenticated human session.');
  }
  if (identity.credential_type !== 'scoped_api_key') {
    throw new Error('Canon authority requires a session backed by a live scoped credential.');
  }
  if (req.auth?.session_id !== identity.session_id || req.auth?.actor_id !== identity.actor_id) {
    throw new Error('Canon authority session does not match the authenticated request.');
  }
  if (!roleAtLeast(identity, 'creator')) {
    throw new Error('Canon authority requires creator-or-higher role.');
  }
  const allowed = identity.workspace_ids || [];
  if (!allowed.includes('*') && !allowed.includes(normalizedWorkspace)) {
    throw new Error('Canon authority session does not allow this workspace.');
  }

  const grant = Object.freeze({
    grant_id: `canon_grant_${randomUUID()}`,
    workspace_id: normalizedWorkspace,
    actor_id: identity.actor_id,
    session_id: identity.session_id,
    request_id: String(req.request_id || '')
  });
  canonAuthorityGrants.add(grant);
  canonAuthorityGrantSessions.set(grant, { token, session_id: identity.session_id });
  return grant;
}

export function assertCanonAuthorityGrant(grant, workspaceId) {
  const normalizedWorkspace = String(workspaceId || '').trim();
  if (!grant || typeof grant !== 'object' || !canonAuthorityGrants.has(grant)) {
    throw new Error('Canon mutation requires independently verified human session authority.');
  }
  if (consumedCanonAuthorityGrants.has(grant)) {
    throw new Error('Canon authority grant has already been consumed.');
  }
  if (grant.workspace_id !== normalizedWorkspace) {
    throw new Error('Canon authority grant workspace does not match the mutation.');
  }

  const origin = canonAuthorityGrantSessions.get(grant);
  const identity = resolveSessionIdentity(origin?.token || '');
  if (!origin || !identity || identity.type !== 'session' || identity.principal_type !== 'human') {
    throw new Error('Canon authority grant is no longer backed by a live authenticated human session.');
  }
  if (identity.credential_type !== 'scoped_api_key') {
    throw new Error('Canon authority grant is no longer backed by a live scoped credential.');
  }
  if (identity.session_id !== origin.session_id || identity.session_id !== grant.session_id || identity.actor_id !== grant.actor_id) {
    throw new Error('Canon authority grant no longer matches its originating session and actor.');
  }
  if (!roleAtLeast(identity, 'creator')) {
    throw new Error('Canon authority grant no longer has creator-or-higher role.');
  }
  const allowed = identity.workspace_ids || [];
  if (!allowed.includes('*') && !allowed.includes(normalizedWorkspace)) {
    throw new Error('Canon authority grant no longer allows this workspace.');
  }

  consumedCanonAuthorityGrants.add(grant);
  return grant;
}

// Global administration requires both the administrator role and an
// explicit unrestricted workspace grant; named-workspace admin is insufficient.
export function requireGlobalAdministrator(req, res, next) {
  return requireRole('administrator')(req, res, () => {
    if (!Array.isArray(req.auth?.workspace_ids) || !req.auth.workspace_ids.includes('*')) {
      return json(res, 403, {
        error: 'global_workspace_forbidden',
        required_workspace_scope: '*',
        request_id: req.request_id
      });
    }
    return next();
  });
}

export function enforceOperatorApiBoundary(req, res, next) {
  const pathname = new URL(req.url, 'http://localhost').pathname;
  const key = `${String(req.method || 'GET').toUpperCase()} ${pathname}`;
  if (!ADMIN_CONTROL_ROOM_ENDPOINTS.has(key)) return next();
  return requireGlobalAdministrator(req, res, next);
}

function workspaceMembershipAllows(req, workspaceId) {
  if (!req.db || !req.auth?.tenant_id || !req.auth?.actor_id) return false;
  try {
    return Boolean(req.db.prepare(`
      SELECT 1 AS allowed FROM workspace_memberships
      WHERE workspace_id = ? AND tenant_id = ? AND actor_id = ?
      LIMIT 1
    `).get(workspaceId, req.auth.tenant_id, req.auth.actor_id));
  } catch {
    return false;
  }
}

function workspaceTenant(req, workspaceId) {
  if (!req.db) return null;
  try {
    const row = req.db.prepare('SELECT tenant_id FROM stories WHERE workspace_id = ?').get(workspaceId);
    return row ? { exists: true, tenant_id: row.tenant_id || null } : null;
  } catch {
    return null;
  }
}

export function assertWorkspaceAccess(req, workspaceId) {
  const normalized = String(workspaceId || '').trim();
  if (!normalized) return true;

  const identity = req.auth || {};
  const allowed = Array.isArray(identity.workspace_ids)
    ? [...new Set(identity.workspace_ids.map(String).filter(Boolean))]
    : [];
  const wildcard = allowed.includes('*');
  const explicitlyAllowed = allowed.includes(normalized);
  const scopeConfigured = allowed.length > 0;
  const owner = workspaceTenant(req, normalized);

  if (owner?.exists && owner.tenant_id && owner.tenant_id !== identity.tenant_id) return false;

  // Explicit non-wildcard workspace scope is a hard authority ceiling. A durable
  // membership can validate access inside it, but cannot widen the credential.
  if (scopeConfigured && !wildcard && !explicitlyAllowed) return false;

  const member = workspaceMembershipAllows(req, normalized);
  if (owner?.exists && !owner.tenant_id) return member;
  if (member) return true;
  if (owner?.exists) return (wildcard || explicitlyAllowed) && owner.tenant_id === identity.tenant_id;

  // Pure helper/unit callers may not attach a database. Preserve explicit scope
  // there; the real server always attaches req.db before workspace authorization.
  if (!req.db && explicitlyAllowed) return true;

  // Preserve the historical administrator wildcard behavior for not-yet-created
  // workspace identifiers without letting a scoped credential escape its list.
  if (wildcard) return identity.role === 'administrator';
  return false;
}

export function requireWorkspaceAccess(req, res, workspaceId) {
  const normalized = String(workspaceId || '').trim();
  if (!normalized) return true;
  if (assertWorkspaceAccess(req, normalized)) return true;
  json(res, 403, { error: 'workspace_forbidden', workspace_id: normalized, request_id: req.request_id });
  return false;
}

export function enforceWorkspaceAccess(req, res, next) {
  const workspaceId = req.params?.workspace_id || req.query?.workspace_id || null;
  if (!workspaceId) return next();
  if (requireWorkspaceAccess(req, res, workspaceId)) return next();
}

export function authSnapshot(req) {
  return {
    actor_id: req.auth?.actor_id || null,
    tenant_id: req.auth?.tenant_id || null,
    role: req.auth?.role || null,
    principal_type: req.auth?.principal_type || 'unknown',
    auth_type: req.auth?.type || null,
    session_id: req.auth?.session_id || null,
    expires_at: req.auth?.expires_at || null,
    request_id: req.request_id || null
  };
}

export function securitySnapshot() {
  const now = Date.now();
  let activeSessionCount;
  if (sessionDb) {
    sessionDb.prepare('DELETE FROM auth_sessions WHERE expires_at <= ?').run(now);
    activeSessionCount = Number(sessionDb.prepare('SELECT COUNT(*) AS total FROM auth_sessions').get().total);
  } else {
    for (const [token, session] of sessions) {
      if (session.expires_at <= now || !scopedCredentialStillAuthorizes(session)) sessions.delete(token);
    }
    activeSessionCount = sessions.size;
  }
  return {
    scoped_key_count: keyRegistry().length,
    legacy_api_key_enabled: Boolean(process.env.API_KEY) && (process.env.NODE_ENV !== 'production' || process.env.ALLOW_LEGACY_API_KEY === 'true'),
    registry_cached: Boolean(registryCache),
    registry_loaded_at_runtime: true,
    principal_classification_required_for_human_authority: true,
    cookie_credentials_enabled: true,
    cookie_name: SESSION_COOKIE_NAME,
    active_session_count: activeSessionCount,
    session_store: sessionDb ? 'sqlite' : 'process_memory',
    session_recovery_supported: Boolean(sessionDb)
  };
}
