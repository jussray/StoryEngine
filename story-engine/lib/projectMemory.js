// lib/projectMemory.js
// Durable project-memory receipts for StoryEngine workspaces.
// Existing canon/entity tables remain authoritative; this ledger versions the
// combined project state so current and future projects can resume consistently.

import { createHash } from 'node:crypto';
import './sqliteTransaction.js';
import { listMemoryEntities } from './memoryEngine.js';
import { canonSnapshot } from './canonMemory.js';
import { getStoryGenome } from './storyGenome.js';
import { creativeProfileContext } from './creativeProfile.js';
import { log } from '../models/eventModel.js';

const ENTITY_TYPES = Object.freeze([
  'characters',
  'locations',
  'relationships',
  'lore',
  'objects',
  'timeline'
]);

function ensureSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS project_memory_versions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      memory_hash TEXT NOT NULL,
      snapshot_json TEXT NOT NULL,
      reason TEXT NOT NULL DEFAULT 'refresh',
      created_at INTEGER NOT NULL,
      UNIQUE(workspace_id, version)
    );
    CREATE INDEX IF NOT EXISTS idx_project_memory_workspace_version
      ON project_memory_versions(workspace_id, version DESC);
  `);
}

function tableExists(db, name) {
  return Boolean(db.prepare(
    "SELECT 1 FROM sqlite_master WHERE type='table' AND name=? LIMIT 1"
  ).get(name));
}

function stableHash(snapshot) {
  return 'sha256:' + createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
}

function creativeProfileState(db, workspaceId) {
  const profile = creativeProfileContext(db, workspaceId);
  if (!profile) return null;
  return {
    story_vision: profile.story_vision,
    story_kind: profile.story_kind,
    emotional_effect: profile.emotional_effect,
    medium: profile.medium,
    audience: profile.audience,
    eli_level: profile.eli_level,
    genre: profile.genre,
    tone: profile.tone,
    goal: profile.goal,
    constraints: profile.constraints,
    outputs: profile.outputs,
    instructions: profile.instructions
  };
}

function semanticEntity(entity) {
  if (!entity || typeof entity !== 'object') return entity;
  const {
    id,
    workspace_id,
    version,
    created_at,
    updated_at,
    ...semantic
  } = entity;
  return semantic;
}

function assistAuthorityState(db, workspaceId) {
  if (!tableExists(db, 'workspace_assist_profiles')) return null;
  const row = db.prepare(`
    SELECT assist_mode, suggestion_level, overwrite_policy, voice_learning,
      version, created_at, updated_at
    FROM workspace_assist_profiles
    WHERE workspace_id=?
  `).get(workspaceId);
  return row ? {
    assist_mode: row.assist_mode,
    suggestion_level: row.suggestion_level,
    overwrite_policy: row.overwrite_policy,
    voice_learning: Boolean(row.voice_learning)
  } : null;
}

function storyGenomeState(db, workspaceId) {
  const genome = getStoryGenome(db, workspaceId);
  if (!genome) return null;
  const {
    version,
    updated_at,
    generated_at,
    genome_hash,
    ...semantic
  } = genome;
  const semanticJson = JSON.stringify(semantic);
  return {
    ...semantic,
    semantic_hash: 'sha256:' + createHash('sha256').update(semanticJson).digest('hex')
  };
}

function sourceState(db, workspaceId) {
  if (!tableExists(db, 'story_sources') || !tableExists(db, 'source_canon_proposals')) {
    return { source_count: 0, proposal_count: 0, pending_proposals: 0 };
  }
  const sources = db.prepare(
    'SELECT COUNT(*) AS count FROM story_sources WHERE workspace_id=?'
  ).get(workspaceId);
  const proposals = db.prepare(`
    SELECT COUNT(*) AS count,
      SUM(CASE WHEN status='pending' THEN 1 ELSE 0 END) AS pending
    FROM source_canon_proposals
    WHERE workspace_id=?
  `).get(workspaceId);
  return {
    source_count: Number(sources?.count || 0),
    proposal_count: Number(proposals?.count || 0),
    pending_proposals: Number(proposals?.pending || 0)
  };
}

function continuityState(db, workspaceId) {
  const state = db.prepare(`
    SELECT summary, pov, arc_stage, token_budget, state_json, version, updated_at
    FROM lindymode_state
    WHERE workspace_id=?
  `).get(workspaceId) || null;
  const incidents = db.prepare(`
    SELECT incident_id, event_type, severity, status, reason, drift_score,
      recovery_action, created_at, resolved_at
    FROM lindymode_incidents
    WHERE workspace_id=?
    ORDER BY id ASC
  `).all(workspaceId);
  return {
    state: state ? {
      summary: state.summary,
      pov: state.pov,
      arc_stage: state.arc_stage,
      token_budget: Number(state.token_budget || 0),
      version: Number(state.version),
      state: (() => {
        try { return JSON.parse(state.state_json || '{}'); } catch { return {}; }
      })()
    } : null,
    incidents,
    active_incident_count: incidents.filter(item => item.status === 'active').length
  };
}

export function buildProjectMemorySnapshot(db, workspaceId) {
  const story = db.prepare(`
    SELECT workspace_id, title, genre, pitch, mode, schema_version
    FROM stories
    WHERE workspace_id=?
  `).get(workspaceId);
  if (!story) throw new Error('Project workspace not found.');

  const entities = {};
  const entityCounts = {};
  for (const type of ENTITY_TYPES) {
    entities[type] = listMemoryEntities(db, workspaceId, type).map(semanticEntity);
    entityCounts[type] = entities[type].length;
  }

  const unresolvedDiffs = db.prepare(`
    SELECT *
    FROM memory_diffs
    WHERE workspace_id=?
      AND resolved=0
      AND field != 'content_hash'
    ORDER BY conflict DESC, created_at ASC, id ASC
  `).all(workspaceId);
  const chapters = db.prepare(`
    SELECT id, chapter_id, title, content, text, status, position
    FROM chapters
    WHERE workspace_id=?
    ORDER BY position ASC, id ASC
  `).all(workspaceId).map(chapter => ({
    id: chapter.id,
    chapter_id: chapter.chapter_id,
    title: chapter.title,
    status: chapter.status,
    position: chapter.position,
    content_hash: 'sha256:' + createHash('sha256')
      .update(String(chapter.content ?? chapter.text ?? ''))
      .digest('hex')
  }));

  return {
    schema_version: 1,
    workspace_id: workspaceId,
    story,
    creative_profile: creativeProfileState(db, workspaceId),
    assist_authority: assistAuthorityState(db, workspaceId),
    chapter_count: chapters.length,
    chapters,
    canon: canonSnapshot(db, workspaceId),
    entities,
    entity_counts: entityCounts,
    unresolved_memory_diffs: unresolvedDiffs,
    unresolved_conflict_count: unresolvedDiffs.filter(item => Number(item.conflict) === 1).length,
    continuity: continuityState(db, workspaceId),
    genome: storyGenomeState(db, workspaceId),
    sources: sourceState(db, workspaceId)
  };
}

function hydrate(row, { unchanged = false } = {}) {
  if (!row) return null;
  return {
    workspace_id: row.workspace_id,
    version: Number(row.version),
    memory_hash: row.memory_hash,
    reason: row.reason,
    created_at: Number(row.created_at),
    snapshot: JSON.parse(row.snapshot_json || '{}'),
    unchanged
  };
}

export function refreshProjectMemory(db, workspaceId, { reason = 'refresh' } = {}) {
  ensureSchema(db);
  const snapshot = buildProjectMemorySnapshot(db, workspaceId);
  const memoryHash = stableHash(snapshot);
  const current = db.prepare(`
    SELECT *
    FROM project_memory_versions
    WHERE workspace_id=?
    ORDER BY version DESC
    LIMIT 1
  `).get(workspaceId);

  if (current?.memory_hash === memoryHash) return hydrate(current, { unchanged: true });

  const version = Number(current?.version || 0) + 1;
  const createdAt = Date.now();
  db.prepare(`
    INSERT INTO project_memory_versions (
      workspace_id, version, memory_hash, snapshot_json, reason, created_at
    ) VALUES (?, ?, ?, ?, ?, ?)
  `).run(
    workspaceId,
    version,
    memoryHash,
    JSON.stringify(snapshot),
    String(reason || 'refresh'),
    createdAt
  );

  log(db, {
    workspace_id: workspaceId,
    mode: 'story_memory',
    event_type: 'project_memory.version_created',
    payload: {
      version,
      memory_hash: memoryHash,
      reason: String(reason || 'refresh')
    }
  });

  return hydrate(db.prepare(`
    SELECT * FROM project_memory_versions
    WHERE workspace_id=? AND version=?
  `).get(workspaceId, version));
}

export function getProjectMemory(db, workspaceId) {
  ensureSchema(db);
  const current = db.prepare(`
    SELECT version
    FROM project_memory_versions
    WHERE workspace_id=?
    ORDER BY version DESC
    LIMIT 1
  `).get(workspaceId);
  return refreshProjectMemory(db, workspaceId, {
    reason: current ? 'read_reconcile' : 'lazy_bootstrap'
  });
}

export function getProjectMemoryVersion(db, workspaceId, version) {
  ensureSchema(db);
  return hydrate(db.prepare(`
    SELECT *
    FROM project_memory_versions
    WHERE workspace_id=? AND version=?
  `).get(workspaceId, Number(version)));
}

export function listProjectMemoryVersions(db, workspaceId, limit = 50) {
  ensureSchema(db);
  const bounded = Math.max(1, Math.min(Number(limit) || 50, 200));
  return db.prepare(`
    SELECT workspace_id, version, memory_hash, reason, created_at
    FROM project_memory_versions
    WHERE workspace_id=?
    ORDER BY version DESC
    LIMIT ?
  `).all(workspaceId, bounded).map(row => ({
    workspace_id: row.workspace_id,
    version: Number(row.version),
    memory_hash: row.memory_hash,
    reason: row.reason,
    created_at: Number(row.created_at)
  }));
}
