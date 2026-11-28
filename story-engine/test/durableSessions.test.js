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

  configureSessionStore(db);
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

  const expiring = issueSession(actor);
  const expireHash = createHash('sha256').update(expiring.token).digest('hex');
  db.prepare('UPDATE auth_sessions SET expires_at = ? WHERE token_hash = ?').run(Date.now() - 1, expireHash);
  const expiredRequest = { headers: { cookie: sessionCookie(expiring.token, expiring.max_age_seconds) } };
  assert.equal(resolveRequestIdentity(expiredRequest), null);
  assert.equal(securitySnapshot().active_session_count, 0);
});
