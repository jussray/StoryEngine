// routes/bookOs.js
// StoryEngine Book OS endpoints. Workspace-authenticated only.
// GET  /api/book-os/:workspace_id/catalog  -> metadata only, never prompt text
// POST /api/book-os/:workspace_id/run      -> { capability_id, input, idempotency_key }
// A tenant/workspace-scoped receipt claims the run before the model is
// called. Pending or ambiguous results require review, not replay.

import { json } from '../lib/miniRouter.js';
import { requireWorkspaceAccess } from '../lib/securityContext.js';
import { bookOsCatalog, BookOsInputError } from '../lib/bookOsPrompts.js';
import { runBookOsCapability, BookOsOutputError, BookOsPendingError } from '../lib/bookOsService.js';
import { completeJson } from '../lib/llmClient.js';
import { log } from '../models/eventModel.js';

function ensureBookOsTable(db) {
  db.prepare(`CREATE TABLE IF NOT EXISTS book_os_runs (
    idempotency_key TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    capability_id TEXT NOT NULL,
    receipt_json TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`).run();
}

function receiptStore(db, workspaceId) {
  return {
    get(key) {
      const row = db.prepare(
        'SELECT receipt_json FROM book_os_runs WHERE idempotency_key = ? AND workspace_id = ?'
      ).get(key, workspaceId);
      return row ? JSON.parse(row.receipt_json) : null;
    },
    claim(key, capabilityId) {
      return db.prepare(
        `INSERT OR IGNORE INTO book_os_runs
         (idempotency_key, workspace_id, capability_id, receipt_json, created_at)
         VALUES (?, ?, ?, ?, ?)`
      ).run(key, workspaceId, capabilityId, JSON.stringify({ status: 'pending' }), Date.now()).changes === 1;
    },
    finish(key, receipt) {
      const result = db.prepare(
        'UPDATE book_os_runs SET receipt_json = ? WHERE idempotency_key = ? AND workspace_id = ? AND receipt_json = ?'
      ).run(JSON.stringify(receipt), key, workspaceId, JSON.stringify({ status: 'pending' }));
      if (result.changes !== 1) throw new BookOsPendingError();
    }
  };
}

export default function bookOsRoutes(router, db, { modelCompleteJson = completeJson } = {}) {
  ensureBookOsTable(db);

  router.get('/api/book-os/:workspace_id/catalog', (req, res) => {
    const { workspace_id } = req.params;
    if (!requireWorkspaceAccess(req, res, workspace_id)) return;
    json(res, 200, bookOsCatalog());
  });

  router.post('/api/book-os/:workspace_id/run', async (req, res) => {
    const { workspace_id } = req.params;
    if (!requireWorkspaceAccess(req, res, workspace_id)) return;
    const tenantId = req.auth?.tenant_id;
    const { capability_id, input, idempotency_key } = req.body || {};
    const t0 = Date.now();
    try {
      const owner = db.prepare('SELECT tenant_id FROM stories WHERE workspace_id = ?').get(workspace_id);
      if (typeof tenantId !== 'string' || !tenantId.trim() || owner?.tenant_id !== tenantId) {
        return json(res, 403, { error: 'verified_workspace_owner_required' });
      }
      const receipt = await runBookOsCapability({
        capabilityId: capability_id,
        input: input || {},
        idempotencyKey: idempotency_key,
        completeJson: modelCompleteJson,
        store: receiptStore(db, workspace_id),
        scope: [tenantId, workspace_id]
      });
      log(db, {
        workspace_id,
        event_type: 'book_os_run',
        duration_ms: Date.now() - t0,
        payload: {
          capability_id: receipt.capability_id,
          prompt_version: receipt.prompt_version,
          prompt_hash: receipt.prompt_hash,
          deduplicated: receipt.deduplicated
        }
      });
      json(res, 200, receipt);
    } catch (error) {
      if (error instanceof BookOsPendingError) {
        return json(res, 409, { error: error.message, code: error.code });
      }
      if (error instanceof BookOsInputError) {
        return json(res, 400, { error: error.message, code: error.code, missing: error.missing });
      }
      if (error instanceof BookOsOutputError) {
        return json(res, 502, { error: error.message, code: error.code, missing_fields: error.missing_fields });
      }
      json(res, 500, { error: 'Book OS run failed' });
    }
  });
}
