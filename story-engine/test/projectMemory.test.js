import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

import * as Story from '../models/storyModel.js';
import * as Chapter from '../models/chapterModel.js';
import storyRoutes from '../routes/story.js';
import { upsertCreativeProfile } from '../lib/creativeProfile.js';
import { setWorkspaceAssist } from '../lib/assistMode.js';
import { buildStoryGenome } from '../lib/storyGenome.js';
import { createMemoryEntity, deleteMemoryEntity, recordMemoryDiff } from '../lib/memoryEngine.js';
import {
  getProjectMemory,
  refreshProjectMemory,
  listProjectMemoryVersions
} from '../lib/projectMemory.js';

const schema = readFileSync(new URL('../db/schema.sql', import.meta.url), 'utf8');

function createDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(schema);
  return db;
}

function createStory(db, title = 'Memory Story') {
  return Story.create(db, {
    title,
    genre: 'fantasy',
    pitch: 'A persistent world remembers what the creator approved.',
    tenant_id: 'tenant-memory',
    actor_id: 'creator-memory'
  });
}

test('existing projects lazily bootstrap a durable project-memory snapshot', () => {
  const db = createDb();
  try {
    const workspaceId = createStory(db);
    createMemoryEntity(db, workspaceId, 'characters', {
      char_id: 'hero',
      name: 'Mina',
      role: 'protagonist',
      traits: ['curious']
    });

    const memory = getProjectMemory(db, workspaceId);

    assert.equal(memory.workspace_id, workspaceId);
    assert.equal(memory.version, 1);
    assert.match(memory.memory_hash, /^sha256:/);
    assert.equal(memory.snapshot.story.title, 'Memory Story');
    assert.equal(memory.snapshot.entities.characters.length, 1);
    assert.equal(memory.snapshot.entities.characters[0].name, 'Mina');
    assert.equal(memory.snapshot.entity_counts.characters, 1);
    assert.equal(memory.snapshot.chapter_count, 0);
    assert.deepEqual(listProjectMemoryVersions(db, workspaceId).map(item => item.version), [1]);
  } finally {
    db.close();
  }
});

test('unchanged project memory is deduplicated instead of minting fake versions', () => {
  const db = createDb();
  try {
    const workspaceId = createStory(db);
    const first = getProjectMemory(db, workspaceId);
    const second = refreshProjectMemory(db, workspaceId, { reason: 'manual_refresh' });

    assert.equal(second.version, first.version);
    assert.equal(second.memory_hash, first.memory_hash);
    assert.equal(second.unchanged, true);
    assert.equal(listProjectMemoryVersions(db, workspaceId).length, 1);
  } finally {
    db.close();
  }
});

test('real project-memory changes create immutable new versions', () => {
  const db = createDb();
  try {
    const workspaceId = createStory(db);
    const first = getProjectMemory(db, workspaceId);

    createMemoryEntity(db, workspaceId, 'locations', {
      loc_id: 'garden',
      name: 'Moon Garden',
      type: 'garden',
      description: 'Silver flowers open after sunset.'
    });
    const second = refreshProjectMemory(db, workspaceId, { reason: 'memory_entity_created' });

    assert.equal(second.version, first.version + 1);
    assert.notEqual(second.memory_hash, first.memory_hash);
    assert.equal(second.snapshot.entities.locations[0].name, 'Moon Garden');
    assert.deepEqual(
      listProjectMemoryVersions(db, workspaceId).map(item => item.version),
      [2, 1]
    );
  } finally {
    db.close();
  }
});

test('project memory remains strictly isolated by workspace', () => {
  const db = createDb();
  try {
    const alpha = createStory(db, 'Alpha');
    const beta = Story.create(db, {
      title: 'Beta',
      genre: 'mystery',
      pitch: 'Separate tenant memory.',
      tenant_id: 'tenant-beta',
      actor_id: 'creator-beta'
    });

    createMemoryEntity(db, alpha, 'lore', {
      lore_id: 'alpha-law',
      category: 'rule',
      title: 'Alpha Rule',
      content: 'Only Alpha remembers this.',
      canonical: 1
    });

    const alphaMemory = getProjectMemory(db, alpha);
    const betaMemory = getProjectMemory(db, beta);

    assert.equal(alphaMemory.snapshot.entities.lore.length, 1);
    assert.equal(betaMemory.snapshot.entities.lore.length, 0);
    assert.equal(betaMemory.snapshot.story.title, 'Beta');
    assert.ok(!JSON.stringify(betaMemory.snapshot).includes('Alpha Rule'));
  } finally {
    db.close();
  }
});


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

test('new story creation eagerly persists project memory version one', () => {
  const db = createDb();
  try {
    const router = captureRouter();
    storyRoutes(router, db);
    const handler = router.handlers.get('POST /api/story');
    const req = {
      body: {
        title: 'Future Project',
        genre: 'adventure',
        pitch: 'Every new project starts with durable memory.'
      },
      auth: {
        tenant_id: 'tenant-future',
        actor_id: 'creator-future',
        role: 'creator',
        workspace_ids: ['*']
      },
      request_id: 'project-memory-create'
    };
    const res = mockRes();

    handler(req, res);

    assert.equal(res.status, 201);
    assert.ok(res.body.workspace_id);
    assert.equal(res.body.project_memory.version, 1);
    assert.match(res.body.project_memory.memory_hash, /^sha256:/);
    assert.deepEqual(
      listProjectMemoryVersions(db, res.body.workspace_id).map(item => item.version),
      [1]
    );
  } finally {
    db.close();
  }
});

test('returning to an earlier snapshot creates a new immutable version', () => {
  const db = createDb();
  try {
    const workspaceId = createStory(db);
    const a = getProjectMemory(db, workspaceId);
    createMemoryEntity(db, workspaceId, 'locations', { loc_id: 'temporary', name: 'Temporary' });
    const b = refreshProjectMemory(db, workspaceId);
    assert.equal(deleteMemoryEntity(db, workspaceId, 'locations', 'temporary'), true);
    const c = refreshProjectMemory(db, workspaceId);
    assert.equal(c.version, 3);
    assert.equal(c.memory_hash, a.memory_hash);
    assert.notEqual(b.memory_hash, a.memory_hash);
    assert.equal(refreshProjectMemory(db, workspaceId).version, 3);
    assert.deepEqual(listProjectMemoryVersions(db, workspaceId).map(item => item.version), [3, 2, 1]);
  } finally {
    db.close();
  }
});


test('Creative Profile and Assist authority are versioned as project memory', () => {
  const db = createDb();
  try {
    const workspaceId = createStory(db);
    const first = getProjectMemory(db, workspaceId);
    assert.equal(first.snapshot.creative_profile, null);
    assert.equal(first.snapshot.assist_authority, null);

    upsertCreativeProfile(db, workspaceId, {
      story_vision: 'A moonlit expedition learns that maps can remember.',
      story_kind: 'fantasy',
      emotional_effect: 'wonder',
      medium: 'book',
      audience: 'middle_grade',
      goal: 'entertain'
    });
    const second = getProjectMemory(db, workspaceId);
    assert.equal(second.version, 2);
    assert.equal(second.snapshot.creative_profile.medium, 'book');
    assert.equal(second.snapshot.creative_profile.audience, 'middle_grade');
    assert.equal(second.snapshot.creative_profile.emotional_effect, 'wonder');

    setWorkspaceAssist(db, workspaceId, { assist_mode: 'co_writer' });
    const third = getProjectMemory(db, workspaceId);
    assert.equal(third.version, 3);
    assert.equal(third.snapshot.assist_authority.assist_mode, 'co_writer');
    assert.equal(third.snapshot.assist_authority.overwrite_policy, 'never_without_accept');
    assert.notEqual(third.memory_hash, second.memory_hash);
    assert.deepEqual(
      listProjectMemoryVersions(db, workspaceId).map(item => item.version),
      [3, 2, 1]
    );
  } finally {
    db.close();
  }
});


test('repeating semantically identical Creative Profile and Assist writes does not mint fake memory versions', () => {
  const db = createDb();
  try {
    const workspaceId = createStory(db);
    getProjectMemory(db, workspaceId);

    const profile = {
      story_vision: 'A moonlit expedition learns that maps can remember.',
      story_kind: 'fantasy',
      emotional_effect: 'wonder',
      medium: 'book',
      audience: 'middle_grade',
      goal: 'entertain'
    };
    upsertCreativeProfile(db, workspaceId, profile);
    const afterProfile = getProjectMemory(db, workspaceId);
    assert.equal(afterProfile.version, 2);

    upsertCreativeProfile(db, workspaceId, profile);
    const repeatedProfile = getProjectMemory(db, workspaceId);
    assert.equal(repeatedProfile.version, 2);
    assert.equal(repeatedProfile.memory_hash, afterProfile.memory_hash);

    setWorkspaceAssist(db, workspaceId, { assist_mode: 'co_writer' });
    const afterAssist = getProjectMemory(db, workspaceId);
    assert.equal(afterAssist.version, 3);

    setWorkspaceAssist(db, workspaceId, { assist_mode: 'co_writer' });
    const repeatedAssist = getProjectMemory(db, workspaceId);
    assert.equal(repeatedAssist.version, 3);
    assert.equal(repeatedAssist.memory_hash, afterAssist.memory_hash);
  } finally {
    db.close();
  }
});

test('chapter manuscript edits advance project memory through deterministic content hashes', () => {
  const db = createDb();
  try {
    const workspaceId = createStory(db);
    const first = getProjectMemory(db, workspaceId);

    const chapterId = Chapter.create(db, workspaceId, {
      title: 'The First Map',
      content: 'Mina unfolds an old paper map.',
      position: 0
    });
    const second = getProjectMemory(db, workspaceId);
    assert.equal(second.version, first.version + 1);
    assert.equal(second.snapshot.chapter_count, 1);
    assert.match(second.snapshot.chapters[0].content_hash, /^sha256:/);

    Chapter.update(db, chapterId, {
      content: 'Mina unfolds an old paper map and finds a road that was erased.'
    });
    const third = getProjectMemory(db, workspaceId);
    assert.equal(third.version, second.version + 1);
    assert.notEqual(
      third.snapshot.chapters[0].content_hash,
      second.snapshot.chapters[0].content_hash
    );
  } finally {
    db.close();
  }
});


test('rebuilding an unchanged Story Genome does not create fake project-memory history', () => {
  const db = createDb();
  try {
    const workspaceId = createStory(db);
    const first = getProjectMemory(db, workspaceId);
    assert.equal(first.version, 1);

    const genomeOne = buildStoryGenome(db, workspaceId);
    const second = getProjectMemory(db, workspaceId);
    assert.equal(second.version, 2);
    assert.match(second.snapshot.genome.semantic_hash, /^sha256:/);
    assert.equal(second.snapshot.genome.generated_at, undefined);
    assert.equal(second.snapshot.genome.genome_hash, undefined);
    const semanticHash = second.snapshot.genome.semantic_hash;

    const genomeTwo = buildStoryGenome(db, workspaceId);
    assert.equal(genomeTwo.version, genomeOne.version + 1);

    const repeated = getProjectMemory(db, workspaceId);
    assert.equal(repeated.version, 2);
    assert.equal(repeated.memory_hash, second.memory_hash);
    assert.equal(repeated.snapshot.genome.semantic_hash, semanticHash);
    assert.deepEqual(
      listProjectMemoryVersions(db, workspaceId).map(item => item.version),
      [2, 1]
    );
  } finally {
    db.close();
  }
});


test('project memory does not truncate unresolved semantic diffs after five hundred rows', () => {
  const db = createDb();
  try {
    const workspaceId = createStory(db);
    for (let index = 0; index < 501; index += 1) {
      recordMemoryDiff(db, {
        workspace_id: workspaceId,
        chapter_id: null,
        entity_type: 'lore',
        entity_id: `pending-${index}`,
        field: 'content',
        old_value: null,
        new_value: `Pending semantic memory ${index}`,
        conflict: index === 500
      });
    }
    recordMemoryDiff(db, {
      workspace_id: workspaceId,
      chapter_id: 1,
      entity_type: 'chapter',
      entity_id: 'chapter:1',
      field: 'content_hash',
      new_value: 'redundant-audit-hash',
      conflict: false
    });

    const memory = getProjectMemory(db, workspaceId);
    assert.equal(memory.snapshot.unresolved_memory_diffs.length, 501);
    assert.equal(memory.snapshot.unresolved_conflict_count, 1);
    assert.equal(
      memory.snapshot.unresolved_memory_diffs.some(item => item.field === 'content_hash'),
      false
    );
  } finally {
    db.close();
  }
});
