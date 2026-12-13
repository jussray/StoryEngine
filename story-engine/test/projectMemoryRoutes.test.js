import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

import memoryRoutes from '../routes/memory.js';
import * as Story from '../models/storyModel.js';

const schema = readFileSync(new URL('../db/schema.sql', import.meta.url), 'utf8');

function createDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(schema);
  return db;
}

function captureRouter() {
  const handlers = new Map();
  const register = method => (path, handler) => handlers.set(`${method} ${path}`, handler);
  return {
    handlers,
    get: register('GET'),
    post: register('POST'),
    put: register('PUT'),
    delete: register('DELETE')
  };
}

function mockRes() {
  return {
    status: null,
    body: null,
    headers: {},
    writableEnded: false,
    setHeader(key, value) { this.headers[key] = value; },
    writeHead(status) { this.status = status; },
    end(value = '') {
      this.writableEnded = true;
      this.body = value ? JSON.parse(value) : null;
    }
  };
}

function request(db, auth, workspaceId, extra = {}) {
  return {
    db,
    auth,
    params: { workspace_id: workspaceId, ...(extra.params || {}) },
    query: extra.query || {},
    request_id: extra.request_id || 'project-memory-route-test'
  };
}

test('project-memory current and history routes deny foreign workspace before lazy bootstrap', () => {
  const db = createDb();
  try {
    const alpha = Story.create(db, {
      title: 'Alpha',
      genre: 'fantasy',
      pitch: 'Allowed workspace.',
      tenant_id: 'tenant-a',
      actor_id: 'actor-a',
      role: 'creator'
    });
    const beta = Story.create(db, {
      title: 'Beta',
      genre: 'mystery',
      pitch: 'Foreign workspace.',
      tenant_id: 'tenant-b',
      actor_id: 'actor-b',
      role: 'creator'
    });
    const router = captureRouter();
    memoryRoutes(router, db);
    const auth = {
      tenant_id: 'tenant-a',
      actor_id: 'actor-a',
      role: 'creator',
      workspace_ids: [alpha]
    };

    const current = router.handlers.get('GET /api/memory/:workspace_id/project');
    const versions = router.handlers.get('GET /api/memory/:workspace_id/project/versions');
    const version = router.handlers.get('GET /api/memory/:workspace_id/project/versions/:version');

    const allowedRes = mockRes();
    current(request(db, auth, alpha), allowedRes);
    assert.equal(allowedRes.status, 200);
    assert.equal(allowedRes.body.workspace_id, alpha);
    assert.equal(allowedRes.body.version, 1);

    for (const [handler, extra] of [
      [current, {}],
      [versions, {}],
      [version, { params: { version: '1' } }]
    ]) {
      const res = mockRes();
      handler(request(db, auth, beta, extra), res);
      assert.equal(res.status, 403);
      assert.equal(res.body.error, 'workspace_forbidden');
      assert.equal(res.body.workspace_id, beta);
    }

    const foreignRows = db.prepare(
      'SELECT COUNT(*) AS count FROM project_memory_versions WHERE workspace_id=?'
    ).get(beta);
    assert.equal(Number(foreignRows.count), 0);
  } finally {
    db.close();
  }
});
