import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import * as Story from '../models/storyModel.js';
import * as Chapter from '../models/chapterModel.js';
import { upsertState } from '../models/lindymodeModel.js';
import { upsertCreativeProfile, creativeProfileContext } from '../lib/creativeProfile.js';
import { buildStoryGenome, getStoryGenome } from '../lib/storyGenome.js';
import { createMemoryEntity } from '../lib/memoryEngine.js';
import {
  BLUEPRINT_TARGETS,
  buildStoryBlueprint,
  convertBlueprint,
  listBlueprintConversions,
  getBlueprintContinuationOptions
} from '../lib/storyBlueprint.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const schema = readFileSync(join(__dirname, '../db/schema.sql'), 'utf8');
const TEST_IDENTITY = Object.freeze({ tenant_id: 'tenant-test', actor_id: 'actor-test', role: 'creator' });

function createDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(schema);
  return db;
}

function createValidatedBook(db, withState = true) {
  const workspaceId = Story.create(db, {
    title: 'The Little Cloud Garden',
    genre: 'educational',
    pitch: 'A shy cloud learns rain helps flowers grow.',
    ...TEST_IDENTITY
  });
  upsertCreativeProfile(db, workspaceId, {
    story_vision: 'A shy cloud learns rain helps flowers grow.',
    story_kind: 'educational',
    emotional_effect: 'wonder',
    medium: 'picture_book',
    audience: 'eli5',
    goal: 'entertain_and_teach'
  });
  Chapter.create(db, workspaceId, {
    title: 'The Shy Cloud',
    content: 'Cloud hid behind the hill. The garden felt dry. Cloud wondered if rain could help.',
    position: 0
  });
  Chapter.create(db, workspaceId, {
    title: 'Rain Helps',
    content: 'Cloud let soft rain fall. The flowers lifted their faces. Cloud smiled at the garden.',
    position: 1
  });
  if (withState) upsertState(db, workspaceId, { summary: 'Cloud helps the garden.', pov: 'third_person', arc_stage: 'resolution', token_budget: 4000 });
  return workspaceId;
}

test('Blueprint targets include short clips, YouTube Shorts, movies, and IP decks', () => {
  assert.ok(BLUEPRINT_TARGETS.includes('short_clip'));
  assert.ok(BLUEPRINT_TARGETS.includes('youtube_short'));
  assert.ok(BLUEPRINT_TARGETS.includes('movie'));
  assert.ok(BLUEPRINT_TARGETS.includes('ip_deck'));
});

test('a children book becomes a seed-gated story blueprint', () => {
  const db = createDb();
  const workspaceId = createValidatedBook(db);
  const blueprint = buildStoryBlueprint(db, workspaceId);
  assert.equal(blueprint.source_workspace_id, workspaceId);
  assert.equal(blueprint.validation.passed, true);
  assert.deepEqual(blueprint.blueprint.seed_gate.required_order, [
    'book', 'lindymode_validation', 'ooda_decision', 'redteam_seed_check', 'conversion_ready'
  ]);
  assert.equal(blueprint.blueprint.seed_gate.lindymode_validation.passed, true);
  assert.equal(blueprint.blueprint.seed_gate.ooda_decision.passed, true);
  assert.equal(blueprint.blueprint.seed_gate.redteam_seed_check.passed, true);
  assert.equal(blueprint.blueprint.seed_gate.conversion_ready, true);
  assert.ok(blueprint.blueprint.source_project_memory.version >= 1);
  assert.match(blueprint.blueprint.source_project_memory.memory_hash, /^sha256:/);
  assert.deepEqual(blueprint.blueprint.seed_gate.project_memory, blueprint.blueprint.source_project_memory);
  assert.equal(blueprint.blueprint.developmental_profile.age_band, 'about 5');
  assert.equal(blueprint.blueprint.proof.validated_seed_source, true);
  assert.equal(blueprint.blueprint.beats.length, 2);
  db.close();
});

test('continuation options unlock only after seed gate passes', () => {
  const db = createDb();
  const workspaceId = createValidatedBook(db);
  const options = getBlueprintContinuationOptions(db, workspaceId);
  assert.equal(options.seed_gate.conversion_ready, true);
  assert.ok(options.options.length > 0);
  assert.equal(options.options[0].target_medium, 'youtube_short');
  assert.match(options.options[0].continuation_type, /child-safe/);
  db.close();
});

test('a seed-gated book blueprint converts into a YouTube Short workspace with source ownership', () => {
  const db = createDb();
  const workspaceId = createValidatedBook(db);
  const conversion = convertBlueprint(db, workspaceId, 'youtube_short');
  assert.equal(conversion.source_workspace_id, workspaceId);
  assert.equal(conversion.target_medium, 'youtube_short');
  assert.equal(conversion.validation.passed, true);
  assert.equal(conversion.validation.checks.some(check => check.check === 'lindymode_seed_validated' && check.passed), true);
  assert.equal(conversion.validation.checks.some(check => check.check === 'ooda_seed_cleared' && check.passed), true);
  assert.equal(conversion.validation.checks.some(check => check.check === 'redteam_seed_checked' && check.passed), true);
  assert.equal(conversion.validation.checks.some(check => check.check === 'source_ownership_preserved' && check.passed), true);
  assert.ok(conversion.target_workspace_id);
  assert.match(conversion.conversion.structure[0], /hook/i);
  assert.equal(conversion.conversion.source_genome.workspace_id, workspaceId);
  assert.ok(conversion.conversion.source_genome.version >= 1);
  assert.match(conversion.conversion.source_genome.genome_hash, /^sha256:[0-9a-f]{64}$/);
  assert.ok(conversion.conversion.source_project_memory.version >= 1);
  assert.match(conversion.conversion.source_project_memory.memory_hash, /^sha256:/);
  assert.equal(
    conversion.validation.checks.some(check => check.check === 'source_genome_bound' && check.passed),
    true
  );
  assert.equal(
    conversion.validation.checks.some(check => check.check === 'source_project_memory_bound' && check.passed),
    true
  );

  const sourceGenomeAtConversion = { ...conversion.conversion.source_genome };
  Chapter.create(db, workspaceId, {
    title: 'After the Conversion',
    content: 'Cloud learns another lesson after the adaptation already exists.',
    position: 2
  });
  const evolvedGenome = buildStoryGenome(db, workspaceId);
  assert.ok(evolvedGenome.version > sourceGenomeAtConversion.version);
  assert.notEqual(evolvedGenome.genome_hash, sourceGenomeAtConversion.genome_hash);

  const storedConversion = listBlueprintConversions(db, conversion.blueprint_id)[0];
  assert.deepEqual(storedConversion.conversion.source_genome, sourceGenomeAtConversion);
  assert.equal(getStoryGenome(db, workspaceId).version, evolvedGenome.version);

  const derived = Story.get(db, conversion.target_workspace_id);
  assert.equal(derived.tenant_id, TEST_IDENTITY.tenant_id);
  assert.equal(derived.created_by_actor_id, TEST_IDENTITY.actor_id);
  const derivedMemory = db.prepare(`
    SELECT version, reason, memory_hash
    FROM project_memory_versions
    WHERE workspace_id=?
    ORDER BY version DESC
  `).all(conversion.target_workspace_id);
  assert.deepEqual(derivedMemory.map(item => Number(item.version)), [2, 1]);
  assert.deepEqual(derivedMemory.map(item => item.reason), ['derived_workspace_initialized', 'derived_workspace_created']);
  assert.notEqual(derivedMemory[0].memory_hash, derivedMemory[1].memory_hash);

  const targetProfile = creativeProfileContext(db, conversion.target_workspace_id);
  assert.equal(targetProfile.audience, 'eli5');
  assert.ok(targetProfile.constraints.some(item => item.includes('source_blueprint')));
  assert.ok(targetProfile.constraints.some(item => item.includes('Redteam seed check')));
  assert.equal(listBlueprintConversions(db, conversion.blueprint_id).length, 1);
  db.close();
});

test('conversion blocks when Lindymode seed validation fails', () => {
  const db = createDb();
  const workspaceId = Story.create(db, {
    title: 'Empty Seed',
    genre: 'educational',
    pitch: 'A book that is not ready.',
    ...TEST_IDENTITY
  });
  upsertCreativeProfile(db, workspaceId, {
    story_vision: 'A book that is not ready.',
    story_kind: 'educational',
    emotional_effect: 'wonder',
    medium: 'picture_book',
    audience: 'eli5',
    goal: 'entertain_and_teach'
  });
  const blueprint = buildStoryBlueprint(db, workspaceId);
  assert.equal(blueprint.blueprint.seed_gate.conversion_ready, false);
  assert.equal(blueprint.blueprint.seed_gate.status, 'blocked_lindymode');
  assert.throws(() => convertBlueprint(db, workspaceId, 'youtube_short'), /Seed is not conversion-ready/i);
  db.close();
});

test('movie conversion preserves canon promises from the source book', () => {
  const db = createDb();
  const workspaceId = createValidatedBook(db);
  const conversion = convertBlueprint(db, workspaceId, 'movie');
  assert.equal(conversion.conversion.validation_promises.includes('preserve canon and character identity'), true);
  assert.equal(conversion.conversion.validation_promises.includes('adapt pacing to target medium'), true);
  db.close();
});


test('legacy blueprint without source_genome resolves against the exact current immutable Genome', () => {
  const db = createDb();
  const workspaceId = createValidatedBook(db);
  const blueprint = buildStoryBlueprint(db, workspaceId);
  const stored = db.prepare('SELECT blueprint_json FROM story_blueprints WHERE blueprint_id=?')
    .get(blueprint.blueprint_id);
  const legacyBlueprint = JSON.parse(stored.blueprint_json);
  delete legacyBlueprint.source_genome;
  delete legacyBlueprint.canon.genome_hash;
  db.prepare('UPDATE story_blueprints SET blueprint_json=? WHERE blueprint_id=?')
    .run(JSON.stringify(legacyBlueprint), blueprint.blueprint_id);

  const conversion = convertBlueprint(db, workspaceId, 'youtube_short');

  assert.equal(conversion.conversion.source_genome.workspace_id, workspaceId);
  assert.equal(conversion.conversion.source_genome.version, legacyBlueprint.canon.version);
  assert.match(conversion.conversion.source_genome.genome_hash, /^sha256:[0-9a-f]{64}$/);

  db.close();
});

test('conversion fails before creating a target workspace when a legacy blueprint points to an unprovable Genome version', () => {
  const db = createDb();
  const workspaceId = createValidatedBook(db);
  const blueprint = buildStoryBlueprint(db, workspaceId);
  const stored = db.prepare('SELECT blueprint_json FROM story_blueprints WHERE blueprint_id=?')
    .get(blueprint.blueprint_id);
  const legacyBlueprint = JSON.parse(stored.blueprint_json);
  delete legacyBlueprint.source_genome;
  legacyBlueprint.canon.version = 999;
  delete legacyBlueprint.canon.genome_hash;
  db.prepare('UPDATE story_blueprints SET blueprint_json=? WHERE blueprint_id=?')
    .run(JSON.stringify(legacyBlueprint), blueprint.blueprint_id);

  const storyCountBefore = db.prepare('SELECT COUNT(*) AS count FROM stories').get().count;

  assert.throws(
    () => convertBlueprint(db, workspaceId, 'youtube_short'),
    /no immutable historical snapshot/
  );

  const storyCountAfter = db.prepare('SELECT COUNT(*) AS count FROM stories').get().count;
  assert.equal(storyCountAfter, storyCountBefore);
  assert.equal(listBlueprintConversions(db, blueprint.blueprint_id).length, 0);

  db.close();
});


test('conversion rejects a Blueprint whose source Genome declares another workspace', () => {
  const db = createDb();
  const workspaceId = createValidatedBook(db);
  const blueprint = buildStoryBlueprint(db, workspaceId);
  const stored = db.prepare('SELECT blueprint_json FROM story_blueprints WHERE blueprint_id=?')
    .get(blueprint.blueprint_id);
  const corrupted = JSON.parse(stored.blueprint_json);
  corrupted.source_genome.workspace_id = 'foreign-workspace';
  db.prepare('UPDATE story_blueprints SET blueprint_json=? WHERE blueprint_id=?')
    .run(JSON.stringify(corrupted), blueprint.blueprint_id);

  const storyCountBefore = db.prepare('SELECT COUNT(*) AS count FROM stories').get().count;

  assert.throws(
    () => convertBlueprint(db, workspaceId, 'youtube_short'),
    /workspace does not match the source workspace/
  );

  const storyCountAfter = db.prepare('SELECT COUNT(*) AS count FROM stories').get().count;
  assert.equal(storyCountAfter, storyCountBefore);
  assert.equal(listBlueprintConversions(db, blueprint.blueprint_id).length, 0);

  db.close();
});


test('title-only and partially empty manuscripts stop at Lindymode before OODA or Redteam', () => {
  for (const partial of [false, true]) {
    const db = createDb();
    try {
      const workspaceId = Story.create(db, { title: 'Incomplete manuscript', genre: 'educational', pitch: 'A story about plants.', ...TEST_IDENTITY });
      upsertCreativeProfile(db, workspaceId, {
        story_vision: 'A story about plants.', story_kind: 'educational', emotional_effect: 'wonder',
        medium: 'book', audience: 'adult', goal: 'entertain_and_teach'
      });
      if (partial) Chapter.create(db, workspaceId, { title: 'One', content: 'A real manuscript.', position: 0 });
      Chapter.create(db, workspaceId, { title: 'A title is not manuscript content', content: '   ', position: 1 });
      const blueprint = buildStoryBlueprint(db, workspaceId);
      const gate = blueprint.blueprint.seed_gate;
      assert.equal(gate.status, 'blocked_lindymode');
      assert.equal(gate.lindymode_validation.status, 'blocked');
      assert.ok(gate.lindymode_validation.findings.some(finding => finding.code === 'seed_empty_source_units'));
      assert.equal(gate.ooda_decision.status, 'not_run');
      assert.equal(gate.ooda_decision.decision_id, null);
      assert.equal(gate.redteam_seed_check.status, 'not_run');
      assert.equal(gate.redteam_seed_check.challenged_at, null);
      const receipt = db.prepare("SELECT payload FROM events WHERE workspace_id=? AND event_type='story_blueprint.seed_gate_completed' ORDER BY id DESC LIMIT 1").get(workspaceId);
      const event = JSON.parse(receipt.payload);
      assert.deepEqual(event.phase_statuses, { lindymode_validation: 'blocked', ooda_decision: 'not_run', redteam_seed_check: 'not_run' });
      assert.equal(event.ooda_decision_id, null);
      assert.deepEqual(getBlueprintContinuationOptions(db, workspaceId).options, []);
      const before = db.prepare('SELECT COUNT(*) AS count FROM stories').get().count;
      assert.throws(() => convertBlueprint(db, workspaceId, 'youtube_short'), /Seed is not conversion-ready/i);
      assert.equal(db.prepare('SELECT COUNT(*) AS count FROM stories').get().count, before);
      assert.equal(listBlueprintConversions(db, blueprint.blueprint_id).length, 0);
    } finally {
      db.close();
    }
  }
});


test('cached seed without consistent observed phase receipts cannot unlock any continuation until rebuilt', () => {
  for (const corrupt of [
    gate => { delete gate.lindymode_validation.status; },
    gate => { gate.ooda_decision.passed = false; },
    gate => { gate.redteam_seed_check.status = 'not_run'; }
  ]) {
    const db = createDb();
    try {
      const workspaceId = createValidatedBook(db);
      const initial = buildStoryBlueprint(db, workspaceId);
      assert.equal(initial.validation.passed, true);
      const stored = db.prepare('SELECT blueprint_json FROM story_blueprints WHERE blueprint_id=?').get(initial.blueprint_id);
      const old = JSON.parse(stored.blueprint_json);
      corrupt(old.seed_gate);
      db.prepare('UPDATE story_blueprints SET blueprint_json=? WHERE blueprint_id=?').run(JSON.stringify(old), initial.blueprint_id);
      const options = getBlueprintContinuationOptions(db, workspaceId);
      assert.equal(options.seed_gate.status, 'requires_revalidation');
      assert.equal(options.seed_gate.conversion_ready, false);
      assert.deepEqual(options.options, []);
      const count = db.prepare('SELECT COUNT(*) AS count FROM stories').get().count;
      assert.throws(() => convertBlueprint(db, workspaceId, 'youtube_short'), /Seed is not conversion-ready/);
      assert.equal(db.prepare('SELECT COUNT(*) AS count FROM stories').get().count, count);
      assert.equal(listBlueprintConversions(db, initial.blueprint_id).length, 0);
      assert.equal(db.prepare('SELECT blueprint_json FROM story_blueprints WHERE blueprint_id=?').get(initial.blueprint_id).blueprint_json, JSON.stringify(old));
      const rebuilt = buildStoryBlueprint(db, workspaceId);
      assert.equal(rebuilt.validation.passed, true);
      assert.ok(getBlueprintContinuationOptions(db, workspaceId).options.length > 0);
    } finally { db.close(); }
  }
});


test('editing a validated manuscript or preset invalidates new conversions without changing existing lineage', () => {
  const db = createDb();
  try {
    const workspaceId = createValidatedBook(db);
    const initial = buildStoryBlueprint(db, workspaceId);
    const existing = convertBlueprint(db, workspaceId, 'youtube_short');
    const oldGenome = existing.conversion.source_genome;
    const chapter = Chapter.list(db, workspaceId)[0];
    const count = db.prepare('SELECT COUNT(*) AS count FROM stories').get().count;
    Chapter.update(db, chapter.id, { content: '   ' });
    assert.equal(getBlueprintContinuationOptions(db, workspaceId).seed_gate.status, 'requires_revalidation');
    assert.deepEqual(getBlueprintContinuationOptions(db, workspaceId).options, []);
    assert.throws(() => convertBlueprint(db, workspaceId, 'movie'), /Seed is not conversion-ready/);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM stories').get().count, count);
    assert.deepEqual(listBlueprintConversions(db, initial.blueprint_id)[0].conversion.source_genome, oldGenome);
    assert.equal(buildStoryBlueprint(db, workspaceId).validation.passed, false);
    Chapter.update(db, chapter.id, { content: 'Cloud saw a dry garden. Cloud helped the flowers.' });
    assert.equal(buildStoryBlueprint(db, workspaceId).validation.passed, true);
    upsertCreativeProfile(db, workspaceId, {
      story_vision: 'A shy cloud learns rain helps flowers grow.', story_kind: 'educational',
      emotional_effect: 'wonder', medium: 'picture_book', audience: 'eli10', goal: 'entertain_and_teach'
    });
    assert.equal(getBlueprintContinuationOptions(db, workspaceId).seed_gate.status, 'requires_revalidation');
    assert.throws(() => convertBlueprint(db, workspaceId, 'movie'), /Seed is not conversion-ready/);
    assert.equal(listBlueprintConversions(db, initial.blueprint_id).length, 1);
  } finally { db.close(); }
});


test('OODA does not clear a source requiring intervention or recovery, even after an earlier pass', () => {
  const db = createDb();
  try {
    const workspaceId = createValidatedBook(db);
    const first = buildStoryBlueprint(db, workspaceId);
    assert.equal(first.blueprint.seed_gate.ooda_decision.action, 'NORMAL');
    assert.equal(first.validation.passed, true);
    const add = db.prepare(`
      INSERT INTO lindymode_incidents (incident_id, correlation_id, workspace_id, event_type,
        severity, status, reason, drift_score, details_json, created_at)
      VALUES (?, 'seed-regression', ?, 'lindymode.continuity_conflict', 'sev2', 'active', ?, 0.5, '{}', ?)
    `);
    add.run('incident-one', workspaceId, 'Continuity conflict one', Date.now());
    assert.equal(getBlueprintContinuationOptions(db, workspaceId).seed_gate.status, 'requires_revalidation');
    assert.throws(() => convertBlueprint(db, workspaceId, 'movie'), /Seed is not conversion-ready/);
    const intervention = buildStoryBlueprint(db, workspaceId).blueprint.seed_gate;
    assert.equal(intervention.ooda_decision.action, 'INTERVENE');
    assert.equal(intervention.status, 'blocked_ooda');
    assert.equal(intervention.redteam_seed_check.status, 'not_run');
    add.run('incident-two', workspaceId, 'Continuity conflict two', Date.now());
    const recovery = buildStoryBlueprint(db, workspaceId).blueprint.seed_gate;
    assert.equal(recovery.ooda_decision.action, 'RECOVER');
    assert.equal(recovery.status, 'blocked_ooda');
    assert.equal(recovery.redteam_seed_check.status, 'not_run');
    assert.ok(recovery.ooda_decision.recovery_plan.length > 0);
    assert.deepEqual(getBlueprintContinuationOptions(db, workspaceId).options, []);
    assert.equal(listBlueprintConversions(db, first.blueprint_id).length, 0);
    db.prepare("UPDATE lindymode_incidents SET status='resolved' WHERE workspace_id=?").run(workspaceId);
    assert.equal(buildStoryBlueprint(db, workspaceId).validation.passed, true);
  } finally { db.close(); }
});

test('missing Lindymode state cannot authorize a conversion', () => {
  const db = createDb();
  try {
    const workspaceId = createValidatedBook(db, false);
    const gate = buildStoryBlueprint(db, workspaceId).blueprint.seed_gate;
    assert.equal(gate.status, 'blocked_lindymode');
    assert.equal(gate.ooda_decision.status, 'not_run');
    assert.equal(gate.redteam_seed_check.status, 'not_run');
    assert.deepEqual(getBlueprintContinuationOptions(db, workspaceId).options, []);
  } finally { db.close(); }
});

test('a continuity version change requires explicit rebuild even while the source stays ready', () => {
  const db = createDb();
  try {
    const workspaceId = createValidatedBook(db);
    const original = buildStoryBlueprint(db, workspaceId);
    const originalGate = original.blueprint.seed_gate;
    assert.equal(originalGate.ooda_decision.action, 'NORMAL');
    assert.equal(originalGate.ooda_decision.readiness, 'READY');
    assert.ok(originalGate.ooda_decision.state_version > 0);

    // The manuscript and profile remain unchanged; only continuity evidence advances.
    upsertState(db, workspaceId, { summary: 'Cloud brings gentle rain to the garden.' });
    const stale = getBlueprintContinuationOptions(db, workspaceId);
    assert.equal(stale.seed_gate.status, 'requires_revalidation');
    assert.deepEqual(stale.options, []);
    assert.throws(() => convertBlueprint(db, workspaceId, 'movie'), /Seed is not conversion-ready/);
    assert.equal(listBlueprintConversions(db, original.blueprint_id).length, 0);

    const rebuilt = buildStoryBlueprint(db, workspaceId);
    assert.equal(rebuilt.validation.passed, true);
    assert.equal(rebuilt.blueprint.seed_gate.ooda_decision.action, 'NORMAL');
    assert.equal(rebuilt.blueprint.seed_gate.ooda_decision.state_version, originalGate.ooda_decision.state_version + 1);
    assert.notEqual(rebuilt.blueprint.seed_gate.ooda_decision.decision_id, originalGate.ooda_decision.decision_id);
  } finally { db.close(); }
});


test('resolved incident history cannot resurrect an old conversion approval without rebuild', () => {
  const db = createDb();
  try {
    const workspaceId = createValidatedBook(db);
    const original = buildStoryBlueprint(db, workspaceId);
    const originalGate = original.blueprint.seed_gate;
    assert.equal(original.validation.passed, true);
    assert.match(originalGate.ooda_decision.evidence_fingerprint, /^sha256:/);

    db.prepare(`
      INSERT INTO lindymode_incidents (incident_id, correlation_id, workspace_id, event_type,
        severity, status, reason, drift_score, details_json, created_at)
      VALUES ('incident-resurrection', 'seed-resurrection', ?, 'lindymode.continuity_conflict',
        'sev2', 'active', 'Temporary continuity conflict', 0.4, '{}', ?)
    `).run(workspaceId, Date.now());

    assert.equal(getBlueprintContinuationOptions(db, workspaceId).seed_gate.status, 'requires_revalidation');
    assert.throws(() => convertBlueprint(db, workspaceId, 'movie'), /Seed is not conversion-ready/);

    db.prepare(`
      UPDATE lindymode_incidents
      SET status='resolved', recovery_action='author_fix_validated', resolved_at=?
      WHERE incident_id='incident-resurrection'
    `).run(Date.now());

    const stillStale = getBlueprintContinuationOptions(db, workspaceId);
    assert.equal(stillStale.seed_gate.status, 'requires_revalidation');
    assert.deepEqual(stillStale.options, []);
    assert.throws(() => convertBlueprint(db, workspaceId, 'movie'), /Seed is not conversion-ready/);

    const rebuilt = buildStoryBlueprint(db, workspaceId);
    assert.equal(rebuilt.validation.passed, true);
    assert.equal(rebuilt.blueprint.seed_gate.ooda_decision.action, 'NORMAL');
    assert.notEqual(
      rebuilt.blueprint.seed_gate.ooda_decision.evidence_fingerprint,
      originalGate.ooda_decision.evidence_fingerprint
    );
  } finally { db.close(); }
});


test('project memory changes invalidate a validated seed until the blueprint is rebuilt', () => {
  const db = createDb();
  try {
    const workspaceId = createValidatedBook(db);
    const original = buildStoryBlueprint(db, workspaceId);
    const originalMemory = original.blueprint.source_project_memory;
    assert.equal(original.validation.passed, true);

    createMemoryEntity(db, workspaceId, 'lore', {
      lore_id: 'memory-law',
      category: 'world_rule',
      title: 'Rain remembers kindness',
      content: 'Rain only answers when the cloud acts with care.',
      canonical: 1
    });

    const stale = getBlueprintContinuationOptions(db, workspaceId);
    assert.equal(stale.seed_gate.status, 'requires_revalidation');
    assert.deepEqual(stale.options, []);
    assert.throws(
      () => convertBlueprint(db, workspaceId, 'youtube_short'),
      /Seed is not conversion-ready/
    );

    const stored = db.prepare(
      'SELECT validation_json FROM story_blueprints WHERE source_workspace_id=?'
    ).get(workspaceId);
    const validation = JSON.parse(stored.validation_json);
    assert.equal(validation.passed, true);

    const rebuilt = buildStoryBlueprint(db, workspaceId);
    assert.equal(rebuilt.validation.passed, true);
    assert.ok(rebuilt.blueprint.source_project_memory.version > originalMemory.version);
    assert.notEqual(rebuilt.blueprint.source_project_memory.memory_hash, originalMemory.memory_hash);

    const conversion = convertBlueprint(db, workspaceId, 'youtube_short');
    assert.deepEqual(
      conversion.conversion.source_project_memory,
      rebuilt.blueprint.source_project_memory
    );
  } finally {
    db.close();
  }
});


test('legacy validated Blueprint without a project-memory receipt requires one explicit rebuild', () => {
  const db = createDb();
  try {
    const workspaceId = createValidatedBook(db);
    const built = buildStoryBlueprint(db, workspaceId);
    assert.equal(built.validation.passed, true);

    const row = db.prepare(
      'SELECT blueprint_json, validation_json FROM story_blueprints WHERE source_workspace_id=?'
    ).get(workspaceId);
    const blueprint = JSON.parse(row.blueprint_json);
    const validation = JSON.parse(row.validation_json);
    delete blueprint.source_project_memory;
    delete blueprint.seed_gate.project_memory;
    delete validation.seed_gate.project_memory;
    db.prepare(`
      UPDATE story_blueprints
      SET blueprint_json=?, validation_json=?
      WHERE source_workspace_id=?
    `).run(JSON.stringify(blueprint), JSON.stringify(validation), workspaceId);

    const stale = getBlueprintContinuationOptions(db, workspaceId);
    assert.equal(stale.seed_gate.status, 'requires_revalidation');
    assert.deepEqual(stale.options, []);
    assert.throws(
      () => convertBlueprint(db, workspaceId, 'youtube_short'),
      /Seed is not conversion-ready/
    );

    const rebuilt = buildStoryBlueprint(db, workspaceId);
    assert.equal(rebuilt.validation.passed, true);
    assert.ok(rebuilt.blueprint.source_project_memory.version >= 1);
    assert.match(rebuilt.blueprint.source_project_memory.memory_hash, /^sha256:/);
    assert.deepEqual(
      rebuilt.blueprint.seed_gate.project_memory,
      rebuilt.blueprint.source_project_memory
    );
  } finally {
    db.close();
  }
});


test('Lindymode evaluates chapter rules before OODA without mutating existing incidents', () => {
  const db = createDb();
  try {
    const workspaceId = createValidatedBook(db);
    const original = buildStoryBlueprint(db, workspaceId);
    assert.equal(original.validation.passed, true);
    const originalCheck = original.blueprint.seed_gate.lindymode_validation.continuity_check;
    assert.equal(originalCheck.status, 'completed');
    assert.equal(originalCheck.checked_chapter_count, 2);
    upsertState(db, workspaceId, { state: { continuity_rules: [{ type: 'forbidden_phrase', value: 'soft rain', weight: 0.25 }] } });
    assert.equal(getBlueprintContinuationOptions(db, workspaceId).seed_gate.status, 'requires_revalidation');
    const before = db.prepare('SELECT COUNT(*) AS count FROM ooda_decisions WHERE workspace_id=?').get(workspaceId).count;
    const blocked = buildStoryBlueprint(db, workspaceId);
    const gate = blocked.blueprint.seed_gate;
    assert.equal(gate.status, 'blocked_lindymode');
    assert.equal(gate.lindymode_validation.continuity_check.status, 'blocked');
    assert.equal(gate.lindymode_validation.continuity_check.checked_chapter_count, 2);
    assert.equal(gate.lindymode_validation.continuity_check.failed_chapter_count, 1);
    assert.ok(gate.lindymode_validation.findings.some(f => f.code === 'seed_chapter_continuity_failed' && f.rule_types.includes('forbidden_phrase')));
    assert.equal(gate.ooda_decision.status, 'not_run');
    assert.equal(gate.redteam_seed_check.status, 'not_run');
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM ooda_decisions WHERE workspace_id=?').get(workspaceId).count, before);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM lindymode_incidents WHERE workspace_id=?').get(workspaceId).count, 0);
    assert.throws(() => convertBlueprint(db, workspaceId, 'movie'), /Seed is not conversion-ready/);
    const chapter = Chapter.list(db, workspaceId)[1];
    Chapter.update(db, chapter.id, { content: 'Cloud let gentle water fall. The flowers grew.' });
    const rebuilt = buildStoryBlueprint(db, workspaceId);
    assert.equal(rebuilt.validation.passed, true);
    assert.equal(rebuilt.blueprint.seed_gate.lindymode_validation.continuity_check.failed_chapter_count, 0);
  } finally { db.close(); }
});

test('legacy seed with no chapter-rule receipt must be rebuilt', () => {
  const db = createDb();
  try {
    const workspaceId = createValidatedBook(db);
    const built = buildStoryBlueprint(db, workspaceId);
    assert.equal(built.validation.passed, true);
    const row = db.prepare('SELECT blueprint_json, validation_json FROM story_blueprints WHERE source_workspace_id=?').get(workspaceId);
    const blueprint = JSON.parse(row.blueprint_json);
    const validation = JSON.parse(row.validation_json);
    delete blueprint.seed_gate.lindymode_validation.continuity_check;
    delete validation.seed_gate.lindymode_validation.continuity_check;
    db.prepare('UPDATE story_blueprints SET blueprint_json=?, validation_json=? WHERE source_workspace_id=?').run(JSON.stringify(blueprint), JSON.stringify(validation), workspaceId);
    assert.equal(getBlueprintContinuationOptions(db, workspaceId).seed_gate.status, 'requires_revalidation');
    assert.throws(() => convertBlueprint(db, workspaceId, 'movie'), /Seed is not conversion-ready/);
    assert.equal(buildStoryBlueprint(db, workspaceId).validation.passed, true);
  } finally { db.close(); }
});
