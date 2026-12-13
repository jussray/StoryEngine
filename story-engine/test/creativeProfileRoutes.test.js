import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

import creativeProfileRoutes from '../routes/creativeProfile.js';
import * as Story from '../models/storyModel.js';

const schema = readFileSync(new URL('../db/schema.sql', import.meta.url), 'utf8');

function createDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(schema);
  return db;
}

function captureRoutes(db) {
  const routes = new Map();
  const router = {
    get(path, handler) { routes.set(`GET ${path}`, handler); },
    post(path, handler) { routes.set(`POST ${path}`, handler); },
    put(path, handler) { routes.set(`PUT ${path}`, handler); }
  };
  creativeProfileRoutes(router, db);
  return routes;
}

function responseRecorder() {
  return {
    statusCode: null,
    body: '',
    writableEnded: false,
    setHeader() {},
    writeHead(statusCode) { this.statusCode = statusCode; },
    end(chunk = '') { this.body += String(chunk); this.writableEnded = true; }
  };
}

test('Creative Profile create and update advance project-memory receipts', () => {
  const db = createDb();
  try {
    const workspaceId = Story.create(db, {
      title: 'Profile Memory',
      genre: 'fantasy',
      pitch: 'Creative intent is part of the story brain.',
      tenant_id: 'tenant-profile',
      actor_id: 'actor-profile',
      role: 'creator'
    });
    const routes = captureRoutes(db);
    const auth = {
      tenant_id: 'tenant-profile',
      actor_id: 'actor-profile',
      role: 'creator',
      workspace_ids: [workspaceId]
    };

    const createReq = {
      db,
      auth,
      request_id: 'profile-create',
      params: { workspace_id: workspaceId },
      body: {
        story_vision: 'A moonlit expedition learns to trust its map.',
        story_kind: 'fantasy',
        emotional_effect: 'wonder',
        medium: 'book',
        audience: 'middle_grade',
        goal: 'entertain'
      }
    };
    const createRes = responseRecorder();
    routes.get('POST /api/creative-profile/:workspace_id')(createReq, createRes);
    assert.equal(createRes.statusCode, 201);
    const created = JSON.parse(createRes.body);
    assert.equal(created.project_memory.version, 1);
    assert.match(created.project_memory.memory_hash, /^sha256:/);

    const updateRes = responseRecorder();
    routes.get('PUT /api/creative-profile/:workspace_id')({
      ...createReq,
      request_id: 'profile-update',
      body: {
        ...createReq.body,
        audience: 'teen',
        tone: 'mysterious'
      }
    }, updateRes);
    assert.equal(updateRes.statusCode, 200);
    const updated = JSON.parse(updateRes.body);
    assert.equal(updated.project_memory.version, 2);
    assert.notEqual(updated.project_memory.memory_hash, created.project_memory.memory_hash);

    const rows = db.prepare(
      'SELECT version, reason, snapshot_json FROM project_memory_versions WHERE workspace_id=? ORDER BY version DESC'
    ).all(workspaceId);
    assert.deepEqual(rows.map(row => Number(row.version)), [2, 1]);
    assert.equal(rows[0].reason, 'creative_profile_updated');
    assert.equal(rows[1].reason, 'creative_profile_created');
    const latest = JSON.parse(rows[0].snapshot_json);
    assert.equal(latest.creative_profile.audience, 'teen');
    assert.equal(latest.creative_profile.tone, 'mysterious');
  } finally {
    db.close();
  }
});
