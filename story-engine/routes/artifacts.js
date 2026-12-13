// routes/artifacts.js

import { json } from '../lib/miniRouter.js';
import { getArtifact, listArtifacts, listArtifactSummaries, validateArtifactWithPlaywright } from '../lib/artifactValidation.js';
import { requireWorkspaceAccess } from '../lib/securityContext.js';
import * as Story from '../models/storyModel.js';
import { buildEpub, MAX_BYTES, MAX_CHAPTERS } from '../lib/bookEpub.js';

function validationBaseUrl() {
  const configured = String(process.env.ARTIFACT_PLAYWRIGHT_BASE_URL || '').trim();
  if (configured) return configured;
  const port = Number(process.env.PORT || 3000);
  return `http://127.0.0.1:${Number.isFinite(port) && port > 0 ? port : 3000}`;
}

export default function artifactRoutes(router, db) {
  function exportEpub(req, res, metadata = null) {
    const { workspace_id } = req.params;
    if (!workspace_id || workspace_id !== workspace_id.trim()) return json(res, 400, { error: 'workspace_required' });
    if (!req.auth?.tenant_id || !req.auth?.actor_id) return json(res, 401, { error: 'authentication_required' });
    if (!requireWorkspaceAccess(req, res, workspace_id)) return;
    try {
      const story = Story.get(db, workspace_id);
      if (!story) return json(res, 404, { error: 'workspace_not_found' });
      const totals = db.prepare('SELECT COUNT(*) AS count, COALESCE(SUM(length(CAST(COALESCE(title, \'\') AS BLOB)) + length(CAST(COALESCE(content, \'\') AS BLOB))), 0) AS bytes FROM chapters WHERE workspace_id = ?').get(workspace_id);
      if (!totals.count || totals.count > MAX_CHAPTERS || totals.bytes > MAX_BYTES) return json(res, 422, { error: 'manuscript_empty_or_outside_export_limit' });
      const chapters = db.prepare('SELECT title, content, position FROM chapters WHERE workspace_id = ? ORDER BY position ASC, id ASC LIMIT ?').all(workspace_id, MAX_CHAPTERS + 1);
      let archive;
      try { archive = buildEpub(story, chapters, metadata); }
      catch { return json(res, 422, { error: 'manuscript_empty_or_outside_export_limit' }); }
      res.writeHead(200, {
        'Content-Type': 'application/epub+zip',
        'Content-Length': archive.length,
        'Content-Disposition': 'attachment; filename="story.epub"',
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff'
      });
      res.end(archive);
    } catch {
      json(res, 500, { error: 'epub_export_failed' });
    }
  }
  router.get('/api/workspaces/:workspace_id/exports/epub', (req, res) => exportEpub(req, res));
  router.post('/api/workspaces/:workspace_id/exports/epub', (req, res) => exportEpub(req, res, req.body || {}));
  router.get('/api/artifacts/:artifact_id', (req, res) => {
    try {
      const artifact = getArtifact(db, req.params.artifact_id);
      if (!artifact) return json(res, 404, { error: 'Artifact not found.' });
      if (!requireWorkspaceAccess(req, res, artifact.workspace_id)) return;
      json(res, 200, artifact);
    } catch (error) {
      json(res, 500, { error: error.message });
    }
  });

  router.get('/api/artifacts/:artifact_id/html', (req, res) => {
    try {
      const artifact = getArtifact(db, req.params.artifact_id);
      if (!artifact) return json(res, 404, { error: 'Artifact not found.' });
      if (!requireWorkspaceAccess(req, res, artifact.workspace_id)) return;
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(artifact.html);
    } catch (error) {
      json(res, 500, { error: error.message });
    }
  });

  router.post('/api/artifacts/:artifact_id/validate', async (req, res) => {
    try {
      const artifact = getArtifact(db, req.params.artifact_id);
      if (!artifact) return json(res, 404, { error: 'Artifact not found.' });
      if (!requireWorkspaceAccess(req, res, artifact.workspace_id)) return;
      json(res, 200, await validateArtifactWithPlaywright(db, req.params.artifact_id, {
        baseUrl: validationBaseUrl(),
        cookieHeader: req.headers?.cookie || ''
      }));
    } catch (error) {
      const status = /not found/i.test(error.message) ? 404 : 400;
      json(res, status, { error: error.message });
    }
  });

  router.get('/api/workspaces/:workspace_id/artifacts', (req, res) => {
    try {
      if (!requireWorkspaceAccess(req, res, req.params.workspace_id)) return;
      const limit = Number(req.query.limit || 50);
      const list = req.query.view === 'summary' ? listArtifactSummaries : listArtifacts;
      json(res, 200, list(db, req.params.workspace_id, limit));
    } catch (error) {
      json(res, 500, { error: error.message });
    }
  });
}
