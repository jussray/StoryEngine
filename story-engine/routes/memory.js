// routes/memory.js

import { json } from '../lib/miniRouter.js';
import { issueCanonAuthorityGrant, requireHumanAuthority, requireWorkspaceAccess, roleAtLeast } from '../lib/securityContext.js';
import {
  MEMORY_ENTITY_TYPES,
  getMemorySnapshot,
  listMemoryEntities,
  createMemoryEntity,
  updateMemoryEntity,
  deleteMemoryEntity,
  listMemoryDiffs,
  getGenomeContext
} from '../lib/memoryEngine.js';
import { canonSnapshot, getCanonAnchor, lockCanonAnchor, setCanonAnchor, unlockCanonAnchor } from '../lib/canonMemory.js';
import { createCanonEvidence } from '../lib/canonEvidence.js';
import {
  analyzeStorySource,
  listSourceCanonState,
  reviewSourceProposal,
  SOURCE_CANON_MAX_CHARS
} from '../lib/sourceCanon.js';
import {
  getProjectMemory,
  getProjectMemoryVersion,
  listProjectMemoryVersions,
  refreshProjectMemory
} from '../lib/projectMemory.js';

function respondError(res, error) {
  const notFound = /not found/i.test(error.message);
  const unknown = /unknown memory entity type/i.test(error.message);
  json(res, notFound ? 404 : unknown ? 400 : 400, { error: error.message });
}

function requireCanonField(body, field) {
  const value = body?.[field];
  if (value === undefined || value === null || String(value).trim() === '') {
    throw new Error(`${field} is required for canon.`);
  }
  return String(value).trim();
}

function canonOverride(value, fallback) {
  const normalized = String(value ?? '').trim();
  return normalized || fallback;
}

function requireCanonReviewer(req) {
  const actorId = String(req.auth?.actor_id || '').trim();
  if (!actorId) throw new Error('Authenticated human actor_id is required for canon evidence.');
  return actorId;
}

function directCanonEvidence(req, { workspace_id, kind, key, value }) {
  const reviewer = requireCanonReviewer(req);
  const requestId = String(req.request_id || '').trim();
  return createCanonEvidence({
    workspace_id,
    kind,
    key,
    statement: value,
    source_ref: `direct-entry:reviewer:${reviewer}`,
    source_version: requestId ? `request:${requestId}` : null,
    authority: 'human'
  });
}

function directCanonLockEvidence(req, { workspace_id, kind, key, value }) {
  const reviewer = requireCanonReviewer(req);
  const requestId = String(req.request_id || '').trim();
  return createCanonEvidence({
    workspace_id,
    kind,
    key,
    statement: value,
    source_ref: `direct-lock:reviewer:${reviewer}`,
    source_version: requestId ? `request:${requestId}` : null,
    authority: 'human'
  });
}

function directCanonUnlockEvidence(req, { workspace_id, kind, key, value }) {
  const reviewer = requireCanonReviewer(req);
  const requestId = String(req.request_id || '').trim();
  return createCanonEvidence({
    workspace_id,
    kind,
    key,
    statement: value,
    source_ref: `direct-unlock:reviewer:${reviewer}`,
    source_version: requestId ? `request:${requestId}` : null,
    authority: 'human'
  });
}

function proposalCanonEvidence(req, db, workspaceId, proposalId, body) {
  const proposal = db.prepare(`
    SELECT proposal_id, source_id, workspace_id, kind, key, value, confidence
    FROM source_canon_proposals
    WHERE proposal_id=? AND workspace_id=?
  `).get(proposalId, workspaceId);
  if (!proposal) throw new Error('Source proposal not found.');

  const source = db.prepare(`
    SELECT source_id, content_hash
    FROM story_sources
    WHERE source_id=? AND workspace_id=?
  `).get(proposal.source_id, workspaceId);
  if (!source?.content_hash) {
    throw new Error('Source proposal cannot be approved without its immutable source hash.');
  }

  const reviewer = requireCanonReviewer(req);
  const kind = canonOverride(body?.kind, proposal.kind);
  const key = canonOverride(body?.key, proposal.key);
  const value = canonOverride(body?.value, proposal.value);

  return createCanonEvidence({
    workspace_id: workspaceId,
    kind,
    key,
    statement: value,
    source_ref: `source:${proposal.source_id};proposal:${proposal.proposal_id};reviewer:${reviewer}`,
    source_version: `sha256:${source.content_hash}`,
    authority: 'human',
    confidence: proposal.confidence
  });
}

function requireCanonAuthority(req, res) {
  if (!requireHumanAuthority(req, res)) return false;
  if (!roleAtLeast(req.auth, 'creator')) {
    json(res, 403, {
      error: 'canon_role_forbidden',
      required_role: 'creator',
      actor_role: req.auth?.role || null,
      request_id: req.request_id || null
    });
    return false;
  }
  return true;
}

export default function memoryRoutes(router, db) {
  router.get('/api/memory/types', (req, res) => {
    json(res, 200, { types: MEMORY_ENTITY_TYPES });
  });

  router.get('/api/memory/:workspace_id/project', (req, res) => {
    if (!requireWorkspaceAccess(req, res, req.params.workspace_id)) return;
    try {
      json(res, 200, getProjectMemory(db, req.params.workspace_id));
    } catch (error) {
      respondError(res, error);
    }
  });

  router.get('/api/memory/:workspace_id/project/versions', (req, res) => {
    if (!requireWorkspaceAccess(req, res, req.params.workspace_id)) return;
    try {
      json(res, 200, {
        workspace_id: req.params.workspace_id,
        versions: listProjectMemoryVersions(db, req.params.workspace_id, req.query.limit)
      });
    } catch (error) {
      respondError(res, error);
    }
  });

  router.get('/api/memory/:workspace_id/project/versions/:version', (req, res) => {
    if (!requireWorkspaceAccess(req, res, req.params.workspace_id)) return;
    try {
      const memory = getProjectMemoryVersion(db, req.params.workspace_id, req.params.version);
      if (!memory) return json(res, 404, { error: 'Project memory version not found.' });
      json(res, 200, memory);
    } catch (error) {
      respondError(res, error);
    }
  });

  router.get('/api/memory/:workspace_id/context', (req, res) => {
    if (!requireWorkspaceAccess(req, res, req.params.workspace_id)) return;
    try {
      json(res, 200, getGenomeContext(db, req.params.workspace_id));
    } catch (error) {
      respondError(res, error);
    }
  });

  router.get('/api/memory/:workspace_id/diffs', (req, res) => {
    if (!requireWorkspaceAccess(req, res, req.params.workspace_id)) return;
    try {
      json(res, 200, listMemoryDiffs(db, req.params.workspace_id, req.query.limit));
    } catch (error) {
      respondError(res, error);
    }
  });

  router.get('/api/memory/:workspace_id/canon', (req, res) => {
    if (!requireWorkspaceAccess(req, res, req.params.workspace_id)) return;
    try {
      json(res, 200, canonSnapshot(db, req.params.workspace_id));
    } catch (error) {
      respondError(res, error);
    }
  });

  router.post('/api/memory/:workspace_id/canon', (req, res) => {
    if (!requireCanonAuthority(req, res)) return;
    if (!requireWorkspaceAccess(req, res, req.params.workspace_id)) return;
    try {
      const body = req.body || {};
      const workspaceId = req.params.workspace_id;
      const kind = requireCanonField(body, 'kind');
      const key = requireCanonField(body, 'key');
      const value = requireCanonField(body, 'value');
      const existingAnchor = getCanonAnchor(db, workspaceId, kind, key);
      const requestedLocked = body.locked === undefined ? undefined : Boolean(body.locked);

      const evidence = directCanonEvidence(req, {
        workspace_id: workspaceId,
        kind,
        key,
        value
      });
      const authorityGrant = issueCanonAuthorityGrant(req, workspaceId);
      const shouldUnlockExisting = Boolean(existingAnchor?.locked && requestedLocked === false);
      const unlockEvidence = shouldUnlockExisting
        ? directCanonUnlockEvidence(req, { workspace_id: workspaceId, kind, key, value: existingAnchor.value })
        : null;
      const unlockAuthorityGrant = shouldUnlockExisting ? issueCanonAuthorityGrant(req, workspaceId) : null;
      const shouldLockExisting = Boolean(existingAnchor && !existingAnchor.locked && requestedLocked === true);
      const lockEvidence = shouldLockExisting
        ? directCanonLockEvidence(req, { workspace_id: workspaceId, kind, key, value })
        : null;
      const lockAuthorityGrant = shouldLockExisting ? issueCanonAuthorityGrant(req, workspaceId) : null;

      const commit = db.transaction(() => {
        if (shouldUnlockExisting) {
          unlockCanonAnchor(db, {
            workspace_id: workspaceId,
            kind,
            key,
            evidence: unlockEvidence,
            authority_grant: unlockAuthorityGrant
          });
        }

        const updated = setCanonAnchor(db, {
          workspace_id: workspaceId,
          kind,
          key,
          value,
          locked: existingAnchor ? undefined : requestedLocked,
          source: 'human',
          evidence,
          authority_grant: authorityGrant
        });

        if (!shouldLockExisting) return updated;

        lockCanonAnchor(db, {
          workspace_id: workspaceId,
          kind,
          key,
          evidence: lockEvidence,
          authority_grant: lockAuthorityGrant
        });
        return getCanonAnchor(db, workspaceId, kind, key);
      });

      const anchor = commit();
      refreshProjectMemory(db, workspaceId, { reason: 'canon_updated' });
      json(res, 201, anchor);
    } catch (error) {
      respondError(res, error);
    }
  });

  router.get('/api/memory/:workspace_id/sources', (req, res) => {
    if (!requireWorkspaceAccess(req, res, req.params.workspace_id)) return;
    try {
      json(res, 200, {
        ...listSourceCanonState(db, req.params.workspace_id),
        max_source_chars: SOURCE_CANON_MAX_CHARS
      });
    } catch (error) {
      respondError(res, error);
    }
  });

  router.post('/api/memory/:workspace_id/sources/analyze', async (req, res) => {
    if (!requireWorkspaceAccess(req, res, req.params.workspace_id)) return;
    try {
      const result = await analyzeStorySource(db, {
        ...(req.body || {}),
        workspace_id: req.params.workspace_id
      });
      refreshProjectMemory(db, req.params.workspace_id, { reason: 'source_analyzed' });
      json(res, 201, result);
    } catch (error) {
      respondError(res, error);
    }
  });

  router.post('/api/memory/:workspace_id/proposals/:proposal_id/review', (req, res) => {
    if (!requireCanonAuthority(req, res)) return;
    if (!requireWorkspaceAccess(req, res, req.params.workspace_id)) return;
    try {
      const body = req.body || {};
      const workspaceId = req.params.workspace_id;
      const proposalId = req.params.proposal_id;
      const input = {
        ...body,
        workspace_id: workspaceId,
        proposal_id: proposalId
      };
      if (String(body.decision || '').trim().toLowerCase() === 'approve') {
        input.evidence = proposalCanonEvidence(req, db, workspaceId, proposalId, body);
        input.authority_grant = issueCanonAuthorityGrant(req, workspaceId);
      }
      const result = reviewSourceProposal(db, input);
      refreshProjectMemory(db, workspaceId, { reason: 'source_proposal_reviewed' });
      json(res, 200, result);
    } catch (error) {
      respondError(res, error);
    }
  });

  router.get('/api/memory/:workspace_id/:type', (req, res) => {
    if (!requireWorkspaceAccess(req, res, req.params.workspace_id)) return;
    try {
      json(res, 200, listMemoryEntities(db, req.params.workspace_id, req.params.type));
    } catch (error) {
      respondError(res, error);
    }
  });

  router.get('/api/memory/:workspace_id', (req, res) => {
    if (!requireWorkspaceAccess(req, res, req.params.workspace_id)) return;
    try {
      const projectMemory = getProjectMemory(db, req.params.workspace_id);
      json(res, 200, {
        ...getMemorySnapshot(db, req.params.workspace_id),
        project_memory: {
          version: projectMemory.version,
          memory_hash: projectMemory.memory_hash,
          reason: projectMemory.reason,
          created_at: projectMemory.created_at
        }
      });
    } catch (error) {
      respondError(res, error);
    }
  });

  router.post('/api/memory/:workspace_id/:type', (req, res) => {
    if (!requireWorkspaceAccess(req, res, req.params.workspace_id)) return;
    try {
      const entity = createMemoryEntity(db, req.params.workspace_id, req.params.type, req.body || {});
      refreshProjectMemory(db, req.params.workspace_id, { reason: 'memory_entity_created' });
      json(res, 201, entity);
    } catch (error) {
      respondError(res, error);
    }
  });

  router.put('/api/memory/:workspace_id/:type/:entity_id', (req, res) => {
    if (!requireWorkspaceAccess(req, res, req.params.workspace_id)) return;
    try {
      const entity = updateMemoryEntity(
        db,
        req.params.workspace_id,
        req.params.type,
        req.params.entity_id,
        req.body || {}
      );
      if (!entity) return json(res, 404, { error: 'Memory entity not found.' });
      refreshProjectMemory(db, req.params.workspace_id, { reason: 'memory_entity_updated' });
      json(res, 200, entity);
    } catch (error) {
      respondError(res, error);
    }
  });

  router.delete('/api/memory/:workspace_id/:type/:entity_id', (req, res) => {
    if (!requireWorkspaceAccess(req, res, req.params.workspace_id)) return;
    try {
      const deleted = deleteMemoryEntity(
        db,
        req.params.workspace_id,
        req.params.type,
        req.params.entity_id
      );
      if (!deleted) return json(res, 404, { error: 'Memory entity not found.' });
      refreshProjectMemory(db, req.params.workspace_id, { reason: 'memory_entity_deleted' });
      json(res, 200, { ok: true, deleted: true });
    } catch (error) {
      respondError(res, error);
    }
  });
}
