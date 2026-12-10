import test from 'node:test';
import { ensureArtifactSchema, listArtifactSummaries } from '../lib/artifactValidation.js';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import {
  buildControlRoomOverview,
  resolveControlRoomIncident,
  forceControlRoomGatePass
} from '../routes/controlRoom.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const schema = readFileSync(join(__dirname, '../db/schema.sql'), 'utf8');

function createDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(schema);
  return db;
}

function seedWorkspace(db, workspaceId = 'workspace-control-room') {
  const now = Date.now();
  db.prepare(`
    INSERT INTO stories (workspace_id, title, schema_version, created_at, updated_at)
    VALUES (?, 'Control Room Story', '1.0.0', ?, ?)
  `).run(workspaceId, now, now);
  db.prepare(`
    INSERT INTO chapters (
      workspace_id, chapter_id, title, content, text, status, position, created_at, updated_at
    ) VALUES (?, 'chapter-1', 'Chapter One', 'She entered the room.', '', 'Drafted', 0, ?, ?)
  `).run(workspaceId, now, now);
  db.prepare(`
    INSERT INTO lindymode_state (
      workspace_id, summary, pov, arc_stage, token_budget, state_json, version, updated_at
    ) VALUES (?, 'Healthy', 'third_person', 'opening', 4000, '{}', 1, ?)
  `).run(workspaceId, now);
  db.prepare(`
    INSERT INTO autonomous_runtime_runs (
      run_id, correlation_id, workspace_id, trigger_type, status,
      steps_json, result_json, created_at, completed_at
    ) VALUES ('run-control-room', 'corr-control-room', ?, 'test', 'completed', '[]', '{}', ?, ?)
  `).run(workspaceId, now, now);
  return workspaceId;
}

test('control room marks continuity unknown when a story has no observed continuity state', () => {
  const db = createDb();
  const now = Date.now();
  db.prepare(`
    INSERT INTO stories (workspace_id, title, schema_version, created_at, updated_at)
    VALUES ('workspace-unobserved', 'Unobserved Story', '1.0.0', ?, ?)
  `).run(now, now);

  const overview = buildControlRoomOverview(db, now);
  const lindy = overview.pipeline_health.find(item => item.key === 'lindymode');

  assert.equal(overview.continuity_health.status, 'unknown');
  assert.equal(overview.continuity_health.story_count, 1);
  assert.equal(overview.continuity_health.evaluated_story_count, 0);
  assert.equal(lindy.status, 'unknown');
  db.close();
});

test('overview works when memory tables are empty', () => {
  const db = createDb();
  seedWorkspace(db);

  const overview = buildControlRoomOverview(db);

  assert.equal(overview.memory.story_drift_count, 0);
  assert.equal(overview.memory.engine_drift_count, 0);
  assert.equal(overview.memory.lessons_today, 0);
  assert.deepEqual(overview.memory.story_conflicts, []);
  assert.deepEqual(overview.memory.confidence_trend, []);
  assert.ok(Array.isArray(overview.pipeline_health));
  db.close();
});

test('memory_diffs conflicts appear as story drift', () => {
  const db = createDb();
  const workspaceId = seedWorkspace(db);
  const now = Date.now();

  db.prepare(`
    INSERT INTO memory_diffs (
      workspace_id, chapter_id, entity_type, entity_id, field,
      old_value, new_value, conflict, resolved, created_at
    ) VALUES (?, 1, 'character', 'mara', 'location', 'City B', 'City A', 1, 0, ?)
  `).run(workspaceId, now);

  const overview = buildControlRoomOverview(db, now);

  assert.equal(overview.memory.story_drift_count, 1);
  assert.equal(overview.memory.story_conflicts.length, 1);
  assert.equal(overview.memory.story_conflicts[0].entity_id, 'mara');
  db.close();
});

test('engine memory repeated mistakes appear as engine drift', () => {
  const db = createDb();
  const workspaceId = seedWorkspace(db);
  const now = Date.now();

  db.prepare(`
    INSERT INTO engine_memory_episodes (
      episode_id, workspace_id, chapter_id, lessons_json,
      repeated_mistake, confidence_before, confidence_after, created_at
    ) VALUES ('episode-control-room', ?, 1, ?, 1, 71, 82, ?)
  `).run(workspaceId, JSON.stringify(['Increase Act II tension.']), now);

  const overview = buildControlRoomOverview(db, now);

  assert.equal(overview.memory.engine_drift_count, 1);
  assert.equal(overview.memory.repeated_mistake_count, 1);
  assert.equal(overview.memory.lessons_today, 1);
  assert.equal(overview.memory.recent_lessons.length, 1);
  assert.equal(overview.memory.confidence_trend.at(-1).confidence_after, 82);
  db.close();
});

test('resolve incident marks a memory diff resolved', () => {
  const db = createDb();
  const workspaceId = seedWorkspace(db);
  const now = Date.now();

  const inserted = db.prepare(`
    INSERT INTO memory_diffs (
      workspace_id, chapter_id, entity_type, entity_id, field,
      old_value, new_value, conflict, resolved, created_at
    ) VALUES (?, 1, 'character', 'mara', 'location', 'City B', 'City A', 1, 0, ?)
  `).run(workspaceId, now);

  const result = resolveControlRoomIncident(db, {
    diff_id: Number(inserted.lastInsertRowid),
    resolution: 'Author confirmed travel occurred between scenes.'
  });
  const diff = db.prepare('SELECT * FROM memory_diffs WHERE id = ?')
    .get(Number(inserted.lastInsertRowid));

  assert.equal(result.ok, true);
  assert.equal(result.resolved, 1);
  assert.equal(diff.resolved, 1);
  assert.match(diff.resolution, /confirmed travel/);
  assert.ok(diff.resolved_at);
  db.close();
});

test('force gate pass writes an OPERATOR_OVERRIDE audit', () => {
  const db = createDb();
  const workspaceId = seedWorkspace(db);

  const result = forceControlRoomGatePass(db, {
    workspace_id: workspaceId,
    chapter_id: 1,
    operator_note: 'Approved after manual continuity review.',
    actor: { actor_id: 'operator-test' }
  });
  const audit = db.prepare('SELECT * FROM release_audits WHERE audit_id = ?').get(result.audit_id);
  const checks = JSON.parse(audit.checks_json);

  assert.equal(result.result, 'OPERATOR_OVERRIDE');
  assert.equal(audit.result, 'OPERATOR_OVERRIDE');
  assert.equal(audit.confidence_score, 100);
  assert.equal(checks[0].check, 'operator_override');
  assert.match(checks[0].note, /manual continuity review/);
  db.close();
});


test('seed receipt projection preserves historical blocked and skipped phases without inferring legacy proof', () => {
  const db = createDb();
  try {
    const workspaceId = seedWorkspace(db);
    assert.deepEqual(buildControlRoomOverview(db).seed_validation_receipts, []);
    const insert = db.prepare("INSERT INTO events (workspace_id, mode, event_type, payload, created_at) VALUES (?, 'story_blueprint', 'story_blueprint.seed_gate_completed', ?, ?)");
    insert.run(workspaceId, JSON.stringify({ status: 'conversion_ready', lindymode_validated: true, ooda_cleared: true, redteam_cleared: true }), 100);
    insert.run(workspaceId, JSON.stringify({
      status: 'blocked_lindymode',
      phase_statuses: { lindymode_validation: 'blocked', ooda_decision: 'not_run', redteam_seed_check: 'not_run' },
      ooda_decision_id: null, continuation_options: [], private_text: 'do not project manuscript'
    }), 200);
    insert.run(workspaceId, JSON.stringify({
      status: 'conversion_ready',
      phase_statuses: { lindymode_validation: 'completed', ooda_decision: 'completed', redteam_seed_check: 'completed' },
      ooda_decision_id: 'decision-test', continuation_options: ['youtube_short']
    }), 300);
    insert.run(workspaceId, JSON.stringify({
      status: 'conversion_ready',
      phase_statuses: { lindymode_validation: 'completed', ooda_decision: 'not_run', redteam_seed_check: 'completed' }
    }), 400);
    const rows = buildControlRoomOverview(db).seed_validation_receipts;
    assert.deepEqual(rows.map(row => row.status), ['unknown', 'conversion_ready', 'blocked_lindymode', 'unknown']);
    assert.equal(rows[2].phases.ooda_decision, 'not_run');
    assert.equal(rows[2].phases.redteam_seed_check, 'not_run');
    assert.equal(rows[3].phases.lindymode_validation, 'unknown');
    assert.equal(rows[1].observed_at, 300);
    assert.equal(rows[1].workspace_id, workspaceId);
    assert.equal(rows[1].evidence_scope, 'historical_event_only');
    assert.equal(JSON.stringify(rows).includes('private_text'), false);
  } finally {
    db.close();
  }
});


test('artifact summary catalog is workspace scoped, bounded, and never promotes stored status without route evidence', () => {
  const db = createDb();
  try {
    const a = seedWorkspace(db);
    db.prepare("INSERT INTO stories (workspace_id,title,schema_version,created_at,updated_at) VALUES ('other','Other','1.0.0',1,1)").run();
    ensureArtifactSchema(db);
    const insert = db.prepare("INSERT INTO story_artifacts (artifact_id,workspace_id,run_id,kind,title,status,content_hash,html,metadata_json,validation_json,created_at,updated_at) VALUES (?,?,?,'html_preview',?,?,?,?,?,?,?,?)");
    insert.run('old',a,'run-one','Old','validated','a'.repeat(64),'<p>private manuscript</p>','{}','{"passed":true}',1,1);
    insert.run('new',a,'run-two','New','validated','b'.repeat(64),'<p>private manuscript</p>','{"private":"secret"}','{"passed":true,"real_route_proof":true}',2,2);
    insert.run('other-asset','other','run-other','Other','generated','c'.repeat(64),'<p>other</p>','{}','{}',3,3);
    const rows = listArtifactSummaries(db,a);
    assert.deepEqual(rows.map(x=>x.artifact_id),['new','old']);
    assert.equal(rows[0].validation_status,'route_validated');
    assert.equal(rows[1].validation_status,'unknown');
    assert.equal(rows[0].run_id,'run-two');
    assert.equal(rows[0].content_hash,'b'.repeat(64));
    assert.equal(listArtifactSummaries(db,a,1).length,1);
    assert.equal(JSON.stringify(rows).includes('private manuscript'),false);
    assert.equal(JSON.stringify(rows).includes('secret'),false);
  } finally { db.close(); }
});
