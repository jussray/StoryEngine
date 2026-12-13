import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import {
  PIPELINE_STAGES,
  parseStoryIntent,
  startStoryEngineRun,
  approveStoryEngineRun,
  getStoryEngineRun,
  storyEngineBrainSnapshot
} from '../lib/storyEngineOrchestrator.js';
import { updateOperatorProfile } from '../lib/operatorProfile.js';
import { setWorkspaceAssist } from '../lib/assistMode.js';
import { drainRuntimeQueue } from '../lib/runtimeDispatcher.js';
import { writeRunSummary, getRunSummary } from '../lib/runSummary.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const schema = readFileSync(join(__dirname, '../db/schema.sql'), 'utf8');
const TEST_IDENTITY = Object.freeze({ tenant_id: 'tenant-test', actor_id: 'actor-test', role: 'creator' });

function createDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(schema);
  return db;
}

test('intent parser resolves medium, audience, and story kind from one request', () => {
  const intent = parseStoryIntent({
    prompt: 'Write me a middle-grade fantasy novel about a girl who finds a sleeping moon.'
  });
  assert.equal(intent.medium, 'book');
  assert.equal(intent.audience, 'middle_grade');
  assert.equal(intent.story_kind, 'fantasy');
  assert.match(intent.title, /Middle-Grade Fantasy Novel/i);
});

test('all required L99 OS Alpha stages have one canonical order', () => {
  assert.deepEqual(PIPELINE_STAGES, [
    'story_engine','intent_parser','creative_profile','ghost','lindymode','ooda',
    'redteam_pre_runtime','runtime','story_memory','learning_engine',
    'playwright_validation','redteam_pre_release','artifacts','release_gate',
    'control_room','complete'
  ]);
});

test('one Story Engine request creates workspace, profile, Ghost plan, Lindymode state, OODA decision, and runtime dispatch', async () => {
  const db = createDb();
  const run = await startStoryEngineRun(db, {
    story_vision: 'Write a middle-grade fantasy novel about a girl who finds a sleeping moon.',
    medium: 'book',
    audience: 'middle_grade',
    story_kind: 'fantasy',
    emotional_effect: 'wonder',
    estimated_cost: 0,
    ...TEST_IDENTITY
  });

  assert.equal(run.status, 'runtime_queued');
  assert.equal(run.current_stage, 'runtime');
  assert.equal(run.intent.medium, 'book');
  assert.equal(run.ghost_plan.tasks.length, 9);
  assert.ok(run.ooda_decision.decision_id);
  assert.ok(run.dispatch_id);
  assert.ok(run.stages.some(stage => stage.stage === 'redteam_pre_runtime' && stage.status === 'completed'));
  assert.ok(db.prepare('SELECT * FROM creative_profiles WHERE workspace_id=?').get(run.workspace_id));
  assert.ok(db.prepare('SELECT * FROM lindymode_state WHERE workspace_id=?').get(run.workspace_id));
  assert.ok(db.prepare('SELECT * FROM runtime_dispatch_queue WHERE dispatch_id=?').get(run.dispatch_id));
  const story = db.prepare('SELECT tenant_id, created_by_actor_id FROM stories WHERE workspace_id=?').get(run.workspace_id);
  assert.equal(story.tenant_id, TEST_IDENTITY.tenant_id);
  assert.equal(story.created_by_actor_id, TEST_IDENTITY.actor_id);
  const initialMemory = db.prepare(
    'SELECT version, reason, memory_hash, snapshot_json FROM project_memory_versions WHERE workspace_id=? ORDER BY version DESC LIMIT 1'
  ).get(run.workspace_id);
  assert.equal(Number(initialMemory.version), 3);
  assert.equal(initialMemory.reason, 'lindymode_initialized');
  assert.match(initialMemory.memory_hash, /^sha256:/);
  const initialSnapshot = JSON.parse(initialMemory.snapshot_json);
  assert.equal(initialSnapshot.creative_profile.audience, 'middle_grade');
  assert.equal(initialSnapshot.creative_profile.medium, 'book');
  assert.equal(initialSnapshot.continuity.state.version, 1);
  assert.deepEqual(
    db.prepare('SELECT version FROM project_memory_versions WHERE workspace_id=? ORDER BY version DESC').all(run.workspace_id).map(row => Number(row.version)),
    [3, 2, 1]
  );
  const creativeStage = run.stages.find(stage => stage.stage === 'creative_profile');
  const lindymodeStage = run.stages.find(stage => stage.stage === 'lindymode');
  assert.equal(creativeStage.details.project_memory.version, 2);
  assert.equal(lindymodeStage.details.project_memory.version, 3);

  const brain = storyEngineBrainSnapshot(db);
  assert.equal(brain.active_count, 1);
  assert.equal(brain.current.active_agent, 'Runtime');
  db.close();
});

test('paid Story Engine work pauses for human operator approval', async () => {
  const db = createDb();
  updateOperatorProfile(db, {
    mode: 'bootstrap',
    monthly_budget: 0,
    approval_threshold: 0,
    prefer_free: true,
    require_recurring_approval: true
  });

  const blocked = await startStoryEngineRun(db, {
    story_vision: 'Create an ELI10 educational comic about how rain forms.',
    medium: 'comic',
    audience: 'eli10',
    story_kind: 'educational',
    emotional_effect: 'wonder',
    estimated_cost: 0.25,
    ...TEST_IDENTITY
  });
  assert.equal(blocked.status, 'awaiting_approval');
  assert.equal(blocked.current_stage, 'redteam_pre_runtime');
  assert.ok(blocked.pre_runtime_findings.some(finding => finding.code === 'operator_approval'));

  const approved = approveStoryEngineRun(db, blocked.run_id);
  assert.equal(approved.status, 'runtime_queued');
  assert.equal(approved.current_stage, 'runtime');
  assert.ok(approved.dispatch_id);
  db.close();
});

test('run retrieval exposes the full operating-system trace', async () => {
  const db = createDb();
  const started = await startStoryEngineRun(db, {
    story_vision: 'Write a mystery podcast for teens.',
    medium: 'podcast',
    audience: 'teen',
    story_kind: 'mystery',
    emotional_effect: 'excitement',
    estimated_cost: 0,
    ...TEST_IDENTITY
  });
  const run = await getStoryEngineRun(db, started.run_id, { resume: false });
  const stages = run.stages.map(stage => stage.stage);
  assert.deepEqual(stages.slice(0, 8), [
    'story_engine','intent_parser','creative_profile','ghost',
    'lindymode','ooda','redteam_pre_runtime','runtime'
  ]);
  assert.equal(run.active_agent, 'Runtime');
  db.close();
});

test('Control Room historian writes a searchable permanent run summary', async () => {
  const db = createDb();
  const run = await startStoryEngineRun(db, {
    story_vision: 'Write an ELI10 adventure about a small robot learning courage.',
    medium: 'book',
    audience: 'eli10',
    story_kind: 'adventure',
    emotional_effect: 'hope',
    estimated_cost: 0,
    ...TEST_IDENTITY
  });

  db.prepare(`
    INSERT INTO release_audits (
      audit_id, workspace_id, result, confidence_score,
      checks_json, blockers_json, created_at
    ) VALUES ('audit-test', ?, 'READY', 91, '[]', '[]', ?)
  `).run(run.workspace_id, Date.now());
  db.prepare('UPDATE story_engine_runs SET release_audit_id=? WHERE run_id=?').run('audit-test', run.run_id);

  const summary = writeRunSummary(db, run.run_id, {
    final_status: 'complete',
    release_result: 'READY',
    confidence_before: 82,
    confidence_after: 91
  });
  assert.equal(summary.final_status, 'complete');
  assert.equal(summary.release_result, 'READY');
  assert.equal(summary.confidence_before, 82);
  assert.equal(summary.confidence_after, 91);
  assert.equal(summary.summary.request, run.request_text);
  assert.ok(summary.stage_timings.length >= 8);
  assert.equal(getRunSummary(db, run.run_id).summary_id, summary.summary_id);
  db.close();
});


test('Anthropic spending limit blocks autonomous runtime without becoming a failed Story Engine run', async () => {
  const priorAnthropic = process.env.ANTHROPIC_API_KEY;
  const priorFetch = globalThis.fetch;
  const secret = 'runtime-spending-limit-secret';
  const db = createDb();
  try {
    process.env.ANTHROPIC_API_KEY = secret;
    globalThis.fetch = async () => new Response(JSON.stringify({
      type: 'error',
      error: {
        type: 'invalid_request_error',
        message: `Account spending limit reached. reflected=${secret}`
      }
    }), { status: 400 });

    const started = await startStoryEngineRun(db, {
      story_vision: 'Write a compact fantasy book about a lighthouse that remembers lost ships.',
      medium: 'book',
      audience: 'adult',
      story_kind: 'fantasy',
      emotional_effect: 'wonder',
      estimated_cost: 0,
      ...TEST_IDENTITY
    });

    assert.equal(started.status, 'runtime_queued');
    assert.equal(started.ghost_plan.draft.blocker_reason, 'spending_limit');
    assert.equal(JSON.stringify(started.ghost_plan).includes(secret), false);

    setWorkspaceAssist(db, started.workspace_id, { assist_mode: 'autonomous_studio' });
    const drained = await drainRuntimeQueue(db, 1);
    assert.equal(drained.length, 1);
    assert.equal(drained[0].status, 'blocked');
    assert.equal(drained[0].blocker_reason, 'spending_limit');
    assert.equal(drained[0].error_code, 'writing_provider_blocked');

    const dispatch = db.prepare('SELECT * FROM runtime_dispatch_queue WHERE dispatch_id=?').get(started.dispatch_id);
    assert.equal(dispatch.status, 'blocked');
    assert.equal(dispatch.blocker_reason, 'spending_limit');
    assert.equal(dispatch.error_code, 'writing_provider_blocked');
    assert.equal(String(dispatch.error).includes(secret), false);

    const resumed = await getStoryEngineRun(db, started.run_id);
    assert.equal(resumed.status, 'needs_review');
    const runtimeStage = resumed.stages.filter(stage => stage.stage === 'runtime').at(-1);
    assert.equal(runtimeStage.status, 'blocked');
    assert.equal(runtimeStage.details.blocker_reason, 'spending_limit');
    assert.equal(JSON.stringify(runtimeStage).includes(secret), false);
  } finally {
    db.close();
    globalThis.fetch = priorFetch;
    if (priorAnthropic === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = priorAnthropic;
  }
});


test('Story Memory stage persists a project-memory checkpoint after runtime completes', async () => {
  const db = createDb();
  try {
    const started = await startStoryEngineRun(db, {
      story_vision: 'Write a compact adventure about a cartographer who remembers lost roads.',
      medium: 'book',
      audience: 'adult',
      story_kind: 'adventure',
      emotional_effect: 'wonder',
      estimated_cost: 0,
      ...TEST_IDENTITY
    });

    db.prepare(`
      UPDATE runtime_dispatch_queue
      SET status='completed', run_id='runtime-memory-proof', completed_at=?
      WHERE dispatch_id=?
    `).run(Date.now(), started.dispatch_id);

    const resumed = await getStoryEngineRun(db, started.run_id);
    const memoryStage = resumed.stages.filter(stage => stage.stage === 'story_memory').at(-1);

    assert.ok(memoryStage);
    assert.equal(memoryStage.status, 'completed');
    assert.equal(resumed.memory_changes.length, 1);
    assert.equal(resumed.memory_changes[0].type, 'project_memory');
    assert.equal(resumed.memory_changes[0].action, 'checkpointed');
    assert.ok(resumed.memory_changes[0].version >= 1);
    assert.match(resumed.memory_changes[0].memory_hash, /^sha256:/);
    assert.equal(memoryStage.details.project_memory.version, resumed.memory_changes[0].version);
    assert.equal(memoryStage.details.project_memory.memory_hash, resumed.memory_changes[0].memory_hash);

    const persisted = db.prepare(`
      SELECT version, memory_hash
      FROM project_memory_versions
      WHERE workspace_id=?
      ORDER BY version DESC
      LIMIT 1
    `).get(started.workspace_id);
    assert.equal(Number(persisted.version), resumed.memory_changes[0].version);
    assert.equal(persisted.memory_hash, resumed.memory_changes[0].memory_hash);
  } finally {
    db.close();
  }
});
