import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  configureSessionStore,
  issueSession,
  resolveRequestIdentity,
  revokeSession,
  securitySnapshot,
  sessionCookie
} from '../lib/securityContext.js';

test('opaque session survives SQLite connection restart, revokes, and expires', t => {
  const directory = mkdtempSync(join(tmpdir(), 'storyengine-session-test-'));
  const filename = join(directory, 'sessions.sqlite');
  let db = new DatabaseSync(filename);
  t.after(() => { try { db.close(); } catch {} rmSync(directory, { recursive: true, force: true }); });

  // Upgrade the already-deployed SQLite session schema in place.
  db.exec('CREATE TABLE auth_sessions (token_hash TEXT PRIMARY KEY, session_id TEXT NOT NULL UNIQUE, actor_id TEXT NOT NULL, tenant_id TEXT NOT NULL, role TEXT NOT NULL, workspace_ids_json TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL)');
  configureSessionStore(db);
  for (const column of ['principal_type', 'credential_type', 'credential_fingerprint']) {
    assert.ok(db.prepare('PRAGMA table_info(auth_sessions)').all().some(row => row.name === column));
  }
  assert.equal(securitySnapshot().session_store, 'sqlite');
  assert.equal(securitySnapshot().session_recovery_supported, true);

  const actor = { actor_id: 'writer-1', tenant_id: 'tenant-1', role: 'creator', workspace_ids: ['space-1'] };
  const issued = issueSession(actor);
  const request = { headers: { cookie: sessionCookie(issued.token, issued.max_age_seconds) } };
  const hash = createHash('sha256').update(issued.token).digest('hex');
  const stored = db.prepare('SELECT token_hash, actor_id FROM auth_sessions WHERE token_hash = ?').get(hash);
  assert.equal(stored.actor_id, 'writer-1');
  assert.equal(db.prepare('SELECT count(*) AS n FROM auth_sessions WHERE token_hash = ?').get(issued.token).n, 0);
  assert.equal(securitySnapshot().active_session_count, 1);

  db.close();
  db = new DatabaseSync(filename);
  configureSessionStore(db);
  assert.equal(resolveRequestIdentity(request).actor_id, 'writer-1');
  assert.deepEqual(resolveRequestIdentity(request).workspace_ids, ['space-1']);
  assert.equal(revokeSession(issued.token), true);
  assert.equal(resolveRequestIdentity(request), null);
  assert.equal(revokeSession(issued.token), false);

  const originalRegistry = process.env.L99_API_KEYS_JSON;
  try {
    process.env.L99_API_KEYS_JSON = JSON.stringify([{
      key: 'rotation-check-key', actor_id: 'writer-2', tenant_id: 'tenant-2',
      role: 'editor', principal_type: 'human', workspace_ids: ['space-2']
    }]);
    const explicit = resolveRequestIdentity({ headers: { 'x-api-key': 'rotation-check-key' } });
    const scoped = issueSession(explicit);
    const scopedRequest = { headers: { cookie: sessionCookie(scoped.token, scoped.max_age_seconds) } };
    assert.equal(resolveRequestIdentity(scopedRequest).principal_type, 'human');
    process.env.L99_API_KEYS_JSON = '[]';
    assert.equal(resolveRequestIdentity(scopedRequest), null);
  } finally {
    if (originalRegistry === undefined) delete process.env.L99_API_KEYS_JSON;
    else process.env.L99_API_KEYS_JSON = originalRegistry;
  }

  const expiring = issueSession(actor);
  const expireHash = createHash('sha256').update(expiring.token).digest('hex');
  db.prepare('UPDATE auth_sessions SET expires_at = ? WHERE token_hash = ?').run(Date.now() - 1, expireHash);
  const expiredRequest = { headers: { cookie: sessionCookie(expiring.token, expiring.max_age_seconds) } };
  assert.equal(resolveRequestIdentity(expiredRequest), null);
  assert.equal(securitySnapshot().active_session_count, 0);
});
