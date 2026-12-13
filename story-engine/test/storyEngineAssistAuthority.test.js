import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import {
  resolveStoryEngineAssistMode,
  startHumanLedStoryEngineRun
} from '../lib/storyEngineAssistAuthority.js';
import { setOperatorAssistDefault } from '../lib/assistMode.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const schema = readFileSync(join(__dirname, '../db/schema.sql'), 'utf8');
const TEST_IDENTITY = Object.freeze({ tenant_id: 'tenant-test', actor_id: 'actor-test', role: 'creator' });

function createDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(schema);
  return db;
}

function storyInput(overrides = {}) {
  return {
    story_vision: 'Write a middle-grade fantasy novel about a girl who finds a sleeping moon.',
    medium: 'book',
    audience: 'middle_grade',
    story_kind: 'fantasy',
    emotional_effect: 'wonder',
    ...TEST_IDENTITY,
    ...overrides
  };
}

function assertNoProviderPipelineWork(db, run) {
  assert.deepEqual(run.ghost_plan, {});
  assert.deepEqual(run.ooda_decision, {});
  assert.equal(run.dispatch_id, null);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM runtime_dispatch_queue').get().count, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM lindymode_state WHERE workspace_id=?').get(run.workspace_id).count, 0);
  assert.equal(run.stages.some(stage => stage.stage === 'ghost'), false);
  assert.equal(run.stages.some(stage => stage.stage === 'ooda'), false);
  assert.equal(run.stages.some(stage => stage.stage === 'runtime'), false);
}

test('default Writer authority is resolved before any Ghost or runtime work starts', async () => {
  const db = createDb();
  assert.equal(resolveStoryEngineAssistMode(db), 'writer');

  const run = await startHumanLedStoryEngineRun(db, storyInput(), 'writer');

  assert.equal(run.status, 'writer_active');
  assert.equal(run.current_stage, 'story_engine');
  assert.equal(run.active_agent, 'Human');
  assert.equal(run.assist_profile.assist_mode, 'writer');
  assert.equal(run.assist_profile.permissions.may_draft_without_request, false);
  assert.equal(run.assist_profile.permissions.may_run_full_pipeline, false);
  assert.ok(db.prepare('SELECT * FROM creative_profiles WHERE workspace_id=?').get(run.workspace_id));
  assert.equal(db.prepare('SELECT tenant_id FROM stories WHERE workspace_id=?').get(run.workspace_id).tenant_id, TEST_IDENTITY.tenant_id);
  const writerMemory = db.prepare(
    'SELECT version, reason, memory_hash, snapshot_json FROM project_memory_versions WHERE workspace_id=? ORDER BY version DESC LIMIT 1'
  ).get(run.workspace_id);
  assert.equal(Number(writerMemory.version), 2);
  assert.equal(writerMemory.reason, 'assist_profile_initialized');
  assert.match(writerMemory.memory_hash, /^sha256:/);
  assert.equal(run.project_memory.version, 2);
  assert.equal(run.project_memory.memory_hash, writerMemory.memory_hash);
  const writerSnapshot = JSON.parse(writerMemory.snapshot_json);
  assert.equal(writerSnapshot.creative_profile.audience, 'middle_grade');
  assert.equal(writerSnapshot.assist_authority.assist_mode, 'writer');
  assert.deepEqual(
    db.prepare('SELECT version FROM project_memory_versions WHERE workspace_id=? ORDER BY version DESC').all(run.workspace_id).map(row => Number(row.version)),
    [2, 1]
  );
  assertNoProviderPipelineWork(db, run);
  db.close();
});

test('Co-Writer initializes shared authority without silently drafting or dispatching', async () => {
  const db = createDb();
  const run = await startHumanLedStoryEngineRun(db, storyInput({ assist_mode: 'co_writer' }), 'co_writer');

  assert.equal(run.status, 'co_writer_ready');
  assert.equal(run.active_agent, 'Human + L99');
  assert.equal(run.assist_profile.assist_mode, 'co_writer');
  assert.equal(run.assist_profile.permissions.may_draft_without_request, false);
  assert.equal(run.assist_profile.permissions.may_run_full_pipeline, false);
  const coWriterMemory = db.prepare(
    'SELECT version, reason, snapshot_json FROM project_memory_versions WHERE workspace_id=? ORDER BY version DESC LIMIT 1'
  ).get(run.workspace_id);
  assert.equal(Number(coWriterMemory.version), 2);
  assert.equal(coWriterMemory.reason, 'assist_profile_initialized');
  assert.equal(run.project_memory.version, 2);
  const coWriterSnapshot = JSON.parse(coWriterMemory.snapshot_json);
  assert.equal(coWriterSnapshot.creative_profile.medium, 'book');
  assert.equal(coWriterSnapshot.assist_authority.assist_mode, 'co_writer');
  assertNoProviderPipelineWork(db, run);
  db.close();
});

test('legacy/default assist aliases resolve before orchestration authority is selected', () => {
  const db = createDb();
  assert.equal(resolveStoryEngineAssistMode(db, 'human_first'), 'writer');
  assert.equal(resolveStoryEngineAssistMode(db, 'system_first'), 'director');
  setOperatorAssistDefault(db, 'co_writer');
  assert.equal(resolveStoryEngineAssistMode(db), 'co_writer');
  assert.throws(() => resolveStoryEngineAssistMode(db, 'not-a-mode'), /Unsupported assist mode/);
  db.close();
});
