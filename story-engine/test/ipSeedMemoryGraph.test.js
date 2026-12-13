import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import * as Story from '../models/storyModel.js';
import * as Chapter from '../models/chapterModel.js';
import { upsertState } from '../models/lindymodeModel.js';
import { upsertCreativeProfile } from '../lib/creativeProfile.js';
import { buildStoryBlueprint } from '../lib/storyBlueprint.js';
import { createMemoryEntity } from '../lib/memoryEngine.js';
import { buildIpSeed, getIpSeed, ipSeedOverview, proposeSeedUpdate } from '../lib/ipSeedMemoryGraph.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const schema = readFileSync(join(__dirname, '../db/schema.sql'), 'utf8');
const TEST_IDENTITY = Object.freeze({ tenant_id: 'tenant-test', actor_id: 'actor-test', role: 'creator' });

function createDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(schema);
  return db;
}

function createBook(db) {
  const workspaceId = Story.create(db, {
    title: 'Little Cloud Garden',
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
  upsertState(db, workspaceId, { summary: 'Cloud helps the garden.', pov: 'third_person', arc_stage: 'resolution', token_budget: 4000 });
  return workspaceId;
}

test('IP Seed builds a living memory graph from a validated blueprint', () => {
  const db = createDb();
  const workspaceId = createBook(db);
  const seed = buildIpSeed(db, workspaceId);

  assert.equal(seed.source_workspace_id, workspaceId);
  assert.ok(seed.seed_id.startsWith('seed_'));
  assert.ok(seed.seed.seed_version.startsWith('seed:v'));
  assert.ok(seed.seed.project_memory.version >= 1);
  assert.match(seed.seed.project_memory.memory_hash, /^sha256:/);
  assert.ok(seed.nodes.some(node => node.node_type === 'story'));
  assert.ok(seed.nodes.some(node => node.node_type === 'character'));
  assert.ok(seed.nodes.some(node => node.node_type === 'emotional_beat'));
  assert.ok(seed.nodes.some(node => node.node_type === 'visual_language'));
  assert.ok(seed.edges.length > 0);
  assert.ok(seed.health.score > 0);
  db.close();
});

test('IP Seed can be fetched and summarized for Control Room', () => {
  const db = createDb();
  const workspaceId = createBook(db);
  buildIpSeed(db, workspaceId);

  const fetched = getIpSeed(db, workspaceId);
  const overview = ipSeedOverview(db);

  assert.equal(fetched.title, 'Little Cloud Garden');
  assert.equal(overview.seed_count, 1);
  assert.ok(overview.average_seed_health > 0);
  db.close();
});

test('IP Seed records proposed updates without mutating the validated seed', () => {
  const db = createDb();
  const workspaceId = createBook(db);
  const seed = buildIpSeed(db, workspaceId);
  const updated = proposeSeedUpdate(db, workspaceId, {
    source: 'learning_engine',
    reason: 'Readers loved the rain beat.',
    change: { emphasize_beat: 'Rain Helps' }
  });

  assert.equal(updated.seed_id, seed.seed_id);
  assert.equal(updated.proposal.status, 'proposed');
  const refetched = getIpSeed(db, workspaceId);
  assert.ok(refetched.versions.some(version => version.change_type === 'proposed_update'));
  db.close();
});

test('IP Seed persists only resolvable edge endpoints', () => {
  const db = createDb();
  const workspaceId = createBook(db);
  const seed = buildIpSeed(db, workspaceId);
  const persistedNodeIds = new Set(seed.nodes.map(node => node.node_id));
  assert.ok(seed.edges.length > 0);
  for (const edge of seed.edges) {
    assert.ok(persistedNodeIds.has(edge.from_node_id), 'edge source ID must exist');
    assert.ok(persistedNodeIds.has(edge.to_node_id), 'edge target ID must exist');
  }
  db.close();
});


test('IP Seed version advances when an explicitly rebuilt Blueprint binds new project memory', () => {
  const db = createDb();
  try {
    const workspaceId = createBook(db);
    const first = buildIpSeed(db, workspaceId);
    const firstVersion = first.seed_version;
    const firstMemory = first.seed.project_memory;

    createMemoryEntity(db, workspaceId, 'lore', {
      lore_id: 'rain-law',
      category: 'world_rule',
      title: 'Kind rain',
      content: 'Rain strengthens the garden only when Cloud acts with care.',
      canonical: 1
    });

    const rebuiltBlueprint = buildStoryBlueprint(db, workspaceId);
    assert.equal(rebuiltBlueprint.validation.passed, true);
    assert.notEqual(
      rebuiltBlueprint.blueprint.source_project_memory.memory_hash,
      firstMemory.memory_hash
    );

    const second = buildIpSeed(db, workspaceId);
    assert.equal(second.seed_id, first.seed_id);
    assert.notEqual(second.seed_version, firstVersion);
    assert.notEqual(second.seed.project_memory.memory_hash, firstMemory.memory_hash);
    assert.equal(
      second.seed.project_memory.memory_hash,
      rebuiltBlueprint.blueprint.source_project_memory.memory_hash
    );

    const recordedVersions = second.versions.map(item => item.seed_version);
    assert.ok(recordedVersions.includes(firstVersion));
    assert.ok(recordedVersions.includes(second.seed_version));
  } finally {
    db.close();
  }
});
