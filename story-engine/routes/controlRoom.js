// routes/controlRoom.js

import { randomUUID } from 'node:crypto';
import '../lib/sqliteTransaction.js';
import { json } from '../lib/miniRouter.js';
import { observeJussPayCatalog } from '../lib/jussPayStatus.js';
import { getMissionControlSnapshot } from '../lib/missionControl.js';
import { storyEngineBrainSnapshot, bladerHealthSnapshot } from '../lib/storyEngineOrchestrator.js';
import { getRunSummary, listRunSummaries } from '../lib/runSummary.js';
import { ipGrowthOverview } from '../lib/ipGrowthEngine.js';
import { ipStudioOverview } from '../lib/ipStudio.js';
import { campaignStudioOverview } from '../lib/campaignStudio.js';
import { founderEconomicsOverview } from '../lib/bootstrapEngine.js';
import { ipSeedOverview } from '../lib/ipSeedMemoryGraph.js';
import { llmRoutingSnapshot } from '../lib/llmClient.js';
import { authSnapshot, requireRole, requireWorkspaceAccess, requireGlobalAdministrator } from '../lib/securityContext.js';
import {
  ProductBuildDirectiveValidationError,
  executeProductBuildDirective,
  isFounderControlRoomProductController,
} from '../lib/productBuildControl.js';
import registerProductBuildReceiptRoute from './productBuildReceipt.js';
import {
  OPERATOR_PROFILE_OPTIONS,
  getOperatorSummary,
  updateOperatorProfile,
  recordOperatorEvent,
  evaluateOperatorConstraint,
  getOperatorAlerts
} from '../lib/operatorProfile.js';
import { log } from '../models/eventModel.js';

const DAY_MS = 24 * 60 * 60 * 1000;

function safeJson(value, fallback = []) {
  try { return value ? JSON.parse(value) : fallback; } catch { return fallback; }
}

function tableExists(db, tableName) {
  return Boolean(db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name=? LIMIT 1`).get(tableName));
}

function withTransaction(db, callback) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = callback();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch {}
    throw error;
  }
}

function storyMemorySignals(db) {
  if (!tableExists(db, 'memory_diffs')) return { story_drift_count: 0, story_conflicts: [] };
  const count = db.prepare(`SELECT COUNT(*) AS count FROM memory_diffs WHERE conflict=1 AND resolved=0`).get();
  const conflicts = db.prepare(`
    SELECT id, workspace_id, chapter_id, entity_type, entity_id, field,
           old_value, new_value, created_at
    FROM memory_diffs
    WHERE conflict=1 AND resolved=0
    ORDER BY created_at DESC LIMIT 25
  `).all();
  return { story_drift_count: Number(count?.count || 0), story_conflicts: conflicts };
}

function engineMemorySignals(db, now = Date.now()) {
  if (!tableExists(db, 'engine_memory_episodes')) {
    return { engine_drift_count: 0, lessons_today: 0, repeated_mistake_count: 0, recent_lessons: [], confidence_trend: [] };
  }
  const since = now - DAY_MS;
  const drift = db.prepare(`SELECT COUNT(*) AS count FROM engine_memory_episodes WHERE repeated_mistake=1 AND created_at>=?`).get(since);
  const rows = db.prepare(`
    SELECT episode_id, workspace_id, chapter_id, lessons_json,
           repeated_mistake, confidence_before, confidence_after,
           gate_result, user_accepted, created_at
    FROM engine_memory_episodes
    WHERE created_at>=?
    ORDER BY created_at DESC LIMIT 25
  `).all(since);
  const recentLessons = rows.map(row => ({ ...row, lessons: safeJson(row.lessons_json, []) })).filter(row => row.lessons.length > 0);
  const trend = db.prepare(`
    SELECT episode_id, workspace_id, chapter_id, confidence_before,
           confidence_after, gate_result, user_accepted, created_at
    FROM engine_memory_episodes
    WHERE confidence_before IS NOT NULL OR confidence_after IS NOT NULL
    ORDER BY created_at DESC LIMIT 10
  `).all().reverse();
  return {
    engine_drift_count: Number(drift?.count || 0),
    lessons_today: recentLessons.reduce((total, row) => total + row.lessons.length, 0),
    repeated_mistake_count: Number(drift?.count || 0),
    recent_lessons: recentLessons,
    confidence_trend: trend
  };
}

function lineageHealth(db) {
  if (!tableExists(db, 'campaign_clips')) {
    return { total_visual_products: 0, missing_credit_count: 0, platform_versions: 0, status: 'not_initialized' };
  }
  const clips = db.prepare('SELECT COUNT(*) AS count FROM campaign_clips').get();
  const platforms = db.prepare('SELECT COUNT(DISTINCT platform_version) AS count FROM campaign_clips').get();
  return {
    total_visual_products: Number(clips?.count || 0),
    missing_credit_count: 0,
    platform_versions: Number(platforms?.count || 0),
    status: 'credit_policy_attached_at_api_boundary'
  };
}

function continuityEvidenceSignals(db) {
  if (!tableExists(db, 'stories') || !tableExists(db, 'lindymode_state') || !tableExists(db, 'lindymode_incidents')) {
    return {
      status: 'unknown',
      label: 'Unknown',
      story_count: 0,
      evaluated_story_count: 0,
      active_incident_count: 0,
      critical_incident_count: 0,
      evidence_complete: false
    };
  }

  const storyCount = Number(db.prepare('SELECT COUNT(*) AS count FROM stories').get()?.count || 0);
  const evaluatedStoryCount = Number(db.prepare(`
    SELECT COUNT(DISTINCT s.workspace_id) AS count
    FROM stories s
    JOIN lindymode_state ls ON ls.workspace_id = s.workspace_id
    WHERE ls.version > 0
  `).get()?.count || 0);
  const activeIncidentCount = Number(db.prepare(`
    SELECT COUNT(*) AS count
    FROM lindymode_incidents
    WHERE status = 'active'
  `).get()?.count || 0);
  const criticalIncidentCount = Number(db.prepare(`
    SELECT COUNT(*) AS count
    FROM lindymode_incidents
    WHERE status = 'active' AND severity = 'sev3'
  `).get()?.count || 0);

  let status = 'unknown';
  let label = 'Unknown';
  if (criticalIncidentCount > 0) {
    status = 'critical';
    label = 'Critical';
  } else if (activeIncidentCount > 0) {
    status = 'watch';
    label = 'Needs review';
  } else if (storyCount === 0) {
    status = 'idle';
    label = 'No stories';
  } else if (evaluatedStoryCount === storyCount) {
    status = 'ok';
    label = 'Healthy';
  }

  return {
    status,
    label,
    story_count: storyCount,
    evaluated_story_count: evaluatedStoryCount,
    active_incident_count: activeIncidentCount,
    critical_incident_count: criticalIncidentCount,
    evidence_complete: storyCount > 0 && evaluatedStoryCount === storyCount
  };
}

function pipelineHealth(snapshot, memory, brain, growth, ipStudio, campaignStudio, founderEconomics, llm, blader, ipSeed, continuity) {
  const running = Number(snapshot.overview?.running_dispatches || 0);
  const failed = Number(snapshot.overview?.runtime_failures || 0);
  const gateBlocked = Number(snapshot.overview?.release_gate_blocked_count || 0);
  const circuitOpen = Object.values(llm.circuits || {}).some(item => item.open);
  return [
    { key: 'story_engine', label: 'Story Engine', status: brain.active_count ? 'running' : 'ok' },
    { key: 'ghost', label: 'Ghost', status: brain.current?.current_stage === 'ghost' ? 'running' : 'ok' },
    { key: 'blader', label: 'Blader', status: blader.below_threshold_count ? 'watch' : blader.last_run ? 'ok' : 'idle' },
    { key: 'ip_seed', label: 'IP Seed', status: ipSeed.refresh_needed_count ? 'watch' : ipSeed.seed_count ? 'ready' : 'idle' },
    { key: 'lindymode', label: 'Lindymode', status: continuity.status },
    { key: 'ooda', label: 'OODA Loop', status: 'running' },
    { key: 'redteam', label: 'Redteam', status: brain.current?.current_stage?.startsWith('redteam') ? 'running' : 'ok' },
    { key: 'runtime', label: 'Runtime', status: failed ? 'error' : running ? 'running' : 'ok' },
    { key: 'llm_gateway', label: 'LLM Gateway', status: circuitOpen ? 'blocked' : 'ok' },
    { key: 'release_gate', label: 'Release Gate', status: gateBlocked ? 'blocked' : 'ok' },
    { key: 'control_room', label: 'Control Room', status: brain.current?.current_stage === 'control_room' ? 'running' : 'ok' },
    { key: 'story_memory', label: 'Story Memory', status: memory.story_drift_count ? 'watch' : 'ok' },
    { key: 'engine_memory', label: 'Engine Memory', status: memory.engine_drift_count ? 'watch' : 'ok' },
    { key: 'ip_growth', label: 'IP Growth Engine', status: growth.blocked_count ? 'watch' : growth.ready_count ? 'ready' : 'ok' },
    { key: 'ip_studio', label: 'IP Studio', status: ipStudio.total_packs ? 'ready' : 'ok' },
    { key: 'campaign_studio', label: 'Campaign Studio', status: campaignStudio.total_campaigns ? 'ready' : 'ok' },
    { key: 'founder_economics', label: 'Founder Economics', status: founderEconomics.at_risk_count ? 'watch' : 'ok' }
  ];
}

// Project observed seed events only; never infer stage completion from an older
// aggregate receipt or treat a historical receipt as current release authority.
function seedValidationReceipts(db) {
  if (!tableExists(db, 'events')) return [];
  const rows = db.prepare(`
    SELECT id, workspace_id, payload, created_at
    FROM events
    WHERE event_type='story_blueprint.seed_gate_completed' AND mode='story_blueprint'
    ORDER BY created_at DESC, id DESC LIMIT 25
  `).all();
  const allowed = new Set(['completed', 'blocked', 'not_run']);
  return rows.map(row => {
    const payload = safeJson(row.payload, null);
    const raw = payload?.phase_statuses;
    const phases = Object.fromEntries(
      ['lindymode_validation', 'ooda_decision', 'redteam_seed_check'].map(key =>
        [key, allowed.has(raw?.[key]) ? raw[key] : 'unknown'])
    );
    const signature = Object.values(phases).join('/');
    const expected = {
      'completed/completed/completed': 'conversion_ready',
      'blocked/not_run/not_run': 'blocked_lindymode',
      'completed/blocked/not_run': 'blocked_ooda',
      'completed/completed/blocked': 'blocked_redteam'
    }[signature];
    const status = expected && payload?.status === expected &&
      (expected !== 'conversion_ready' || (typeof payload.ooda_decision_id === 'string' && payload.ooda_decision_id.length > 0))
      ? expected : 'unknown';
    return {
      event_id: Number(row.id),
      workspace_id: row.workspace_id,
      observed_at: Number(row.created_at),
      status,
      phases,
      evidence_scope: 'historical_event_only'
    };
  });
}

export function buildControlRoomOverview(db, now = Date.now()) {
  const snapshot = getMissionControlSnapshot(db);
  const memory = { ...storyMemorySignals(db), ...engineMemorySignals(db, now) };
  const operator = getOperatorSummary(db, now);
  const operatorAlerts = getOperatorAlerts(db, snapshot.overview || {});
  const brain = storyEngineBrainSnapshot(db);
  const runSummaries = listRunSummaries(db, 10);
  const ipGrowth = ipGrowthOverview(db);
  const ipStudio = ipStudioOverview(db);
  const campaignStudio = campaignStudioOverview(db);
  const founderEconomics = founderEconomicsOverview(db);
  const llm = llmRoutingSnapshot();
  const lineage = lineageHealth(db);
  const continuity = continuityEvidenceSignals(db);
  const blader = bladerHealthSnapshot(db);
  const ipSeed = ipSeedOverview(db);
  return {
    ...snapshot,
    control_room_generated_at: now,
    memory,
    operator,
    operator_alerts: operatorAlerts,
    story_engine_brain: brain,
    blader_health: blader,
    ip_seed: ipSeed,
    ip_growth: ipGrowth,
    ip_studio: ipStudio,
    campaign_studio: campaignStudio,
    lineage_health: lineage,
    continuity_health: continuity,
    founder_economics: founderEconomics,
    llm_gateway: llm,
    recent_run_summaries: runSummaries,
    seed_validation_receipts: seedValidationReceipts(db),
    pipeline_health: pipelineHealth(snapshot, memory, brain, ipGrowth, ipStudio, campaignStudio, founderEconomics, llm, blader, ipSeed, continuity)
  };
}

export function resolveControlRoomIncident(db, input = {}) {
  const { incident_id: incidentId, diff_id: diffId } = input;
  const resolution = String(input.resolution || '').trim();
  if (!incidentId && !diffId) throw new Error('incident_id or diff_id is required.');
  if (!resolution) throw new Error('resolution is required.');
  const now = Date.now();
  let diffChanges = 0;
  let incidentChanges = 0;
  let workspaceId = input.workspace_id || 'control-room';
  withTransaction(db, () => {
    if (diffId) {
      if (!tableExists(db, 'memory_diffs')) throw new Error('Memory Engine is not available.');
      const diff = db.prepare('SELECT workspace_id FROM memory_diffs WHERE id=?').get(diffId);
      if (!diff) throw new Error('Memory diff not found.');
      workspaceId = diff.workspace_id;
      diffChanges = Number(db.prepare(`UPDATE memory_diffs SET resolved=1, resolution=?, resolved_at=? WHERE id=? AND resolved=0`).run(resolution, now, diffId).changes || 0);
    }
    if (incidentId) {
      const incident = db.prepare('SELECT workspace_id FROM lindymode_incidents WHERE incident_id=?').get(incidentId);
      if (!incident) throw new Error('Lindymode incident not found.');
      workspaceId = incident.workspace_id;
      incidentChanges = Number(db.prepare(`
        UPDATE lindymode_incidents SET status='resolved', recovery_action=?, resolved_at=?
        WHERE incident_id=? AND status='active'
      `).run(`operator:${resolution}`, now, incidentId).changes || 0);
    }
  });
  log(db, { workspace_id: workspaceId, mode: 'control_room', event_type: 'control_room.incident_resolved', payload: { incident_id: incidentId || null, diff_id: diffId || null, resolution, actor: input.actor || null } });
  return { ok: true, incident_id: incidentId || null, diff_id: diffId || null, resolved: diffChanges + incidentChanges, resolution, resolved_at: now };
}

export function forceControlRoomGatePass(db, input = {}) {
  const workspaceId = String(input.workspace_id || '').trim();
  const operatorNote = String(input.operator_note || '').trim();
  if (!workspaceId) throw new Error('workspace_id is required.');
  if (!operatorNote) throw new Error('operator_note is required for an override.');
  if (!input.actor?.actor_id) throw new Error('Authenticated actor identity is required for an override.');
  if (!db.prepare('SELECT workspace_id FROM stories WHERE workspace_id=?').get(workspaceId)) throw new Error('Workspace not found.');
  const auditId = `override_${randomUUID()}`;
  const now = Date.now();
  const checks = [{ check: 'operator_override', passed: true, chapter_id: input.chapter_id ?? null, note: operatorNote, actor: input.actor }];
  db.prepare(`
    INSERT INTO release_audits (audit_id, workspace_id, result, confidence_score, checks_json, blockers_json, created_at)
    VALUES (?, ?, 'OPERATOR_OVERRIDE', 100, ?, '[]', ?)
  `).run(auditId, workspaceId, JSON.stringify(checks), now);
  log(db, { workspace_id: workspaceId, mode: 'control_room', event_type: 'control_room.gate_overridden', payload: { audit_id: auditId, chapter_id: input.chapter_id ?? null, operator_note: operatorNote, actor: input.actor } });
  return { ok: true, audit_id: auditId, workspace_id: workspaceId, chapter_id: input.chapter_id ?? null, result: 'OPERATOR_OVERRIDE', actor: input.actor, created_at: now };
}

function registerOperatorRoutes(router, db, basePath) {
  router.get(`${basePath}/options`, (req, res) => json(res, 200, OPERATOR_PROFILE_OPTIONS));
  router.get(basePath, (req, res) => { try { json(res, 200, getOperatorSummary(db)); } catch (error) { json(res, 500, { error: error.message }); } });
  router.put(basePath, (req, res) => {
    requireGlobalAdministrator(req, res, () => {
      try { const profile = updateOperatorProfile(db, req.body || {}); json(res, 200, { profile, summary: getOperatorSummary(db) }); }
      catch (error) { json(res, 400, { error: error.message }); }
    });
  });
  router.post(`${basePath}/event`, (req, res) => {
    requireGlobalAdministrator(req, res, () => {
      try { const event = recordOperatorEvent(db, req.body || {}); json(res, 201, { event, summary: getOperatorSummary(db) }); }
      catch (error) { json(res, 400, { error: error.message }); }
    });
  });
  router.post(`${basePath}/evaluate-cost`, (req, res) => { try { json(res, 200, evaluateOperatorConstraint(db, req.body || {})); } catch (error) { json(res, 400, { error: error.message }); } });
  router.get(`${basePath}/alerts`, (req, res) => { try { const snapshot = getMissionControlSnapshot(db); json(res, 200, getOperatorAlerts(db, snapshot.overview || {})); } catch (error) { json(res, 500, { error: error.message }); } });
}

export default function controlRoomRoutes(router, db) {
  // Explicit operator request only; never poll the protected provider or pass identity.
  router.get('/api/control-room/jusspay/status', (req, res) => {
    return requireGlobalAdministrator(req, res, async () => {
      const result = await observeJussPayCatalog();
      res.setHeader('Cache-Control', 'private, no-store');
      json(res, 200, { ...result, observed_at: Date.now() });
    });
  });

  // Product-build federation is a single bounded Control Room actuator. The
  // outer /api middleware authenticates first; this route then requires the
  // exact FCR scoped service principal instead of treating admin role alone as
  // authority. Its receipt cannot authorize merge, deploy, or provider writes.
  router.post('/api/control-room/product-build/execute', (req, res) => {
    if (!isFounderControlRoomProductController(req.auth)) {
      return json(res, 403, {
        error: 'founder_control_room_controller_required',
        message: 'Product Control Room execution requires the dedicated authenticated Founder Control Room service principal.',
        request_id: req.request_id,
      });
    }

    try {
      const receipt = executeProductBuildDirective(db, req.body || {});
      return json(res, 200, {
        receipt,
        authority: {
          product_control_room: 'storyengine-control-room',
          caller_tenant: req.auth?.tenant_id ?? null,
          caller_actor: req.auth?.actor_id ?? null,
          execution_authorized_by_directive: true,
          merge_authorized: false,
          deploy_authorized: false,
          provider_mutation_authorized: false,
          external_proof_still_required: true,
        },
      });
    } catch (error) {
      if (error instanceof ProductBuildDirectiveValidationError) {
        return json(res, 400, {
          error: 'invalid_product_build_directive',
          message: error.message,
          request_id: req.request_id,
        });
      }
      console.error(JSON.stringify({
        level: 'error',
        event: 'product_build_execution_failed',
        request_id: req.request_id,
        error_name: error instanceof Error ? error.name : 'Error',
      }));
      return json(res, 500, {
        error: 'product_build_execution_failed',
        message: 'Product build execution failed.',
        request_id: req.request_id,
      });
    }
  });

  registerProductBuildReceiptRoute(router, db);

  // Control Room is a cross-tenant founder/operator surface by design (it
  // aggregates run summaries and health across every workspace), so its
  // reads are gated by role rather than by workspace_id like every other
  // dashboard in this app.
  router.get('/api/control-room/overview', (req, res) => {
    requireRole('administrator')(req, res, () => {
      try { json(res, 200, { ...buildControlRoomOverview(db), viewer: authSnapshot(req) }); } catch (error) { json(res, 500, { error: error.message }); }
    });
  });
  router.get('/api/control-room/run-summaries', (req, res) => {
    requireRole('administrator')(req, res, () => {
      try {
        const url = new URL(req.url, 'http://localhost');
        json(res, 200, listRunSummaries(db, Number(url.searchParams.get('limit') || 25)));
      } catch (error) {
        json(res, 500, { error: error.message });
      }
    });
  });
  router.get('/api/control-room/run-summaries/:run_id', (req, res) => {
    requireRole('administrator')(req, res, () => {
      try {
        const summary = getRunSummary(db, req.params.run_id);
        if (!summary) return json(res, 404, { error: 'Run summary not found.' });
        json(res, 200, summary);
      } catch (error) {
        json(res, 500, { error: error.message });
      }
    });
  });
  registerOperatorRoutes(router, db, '/api/control-room/operator');
  registerOperatorRoutes(router, db, '/api/control-room/founder');
  router.get('/api/control-room/stream', (req, res) => {
    requireRole('administrator')(req, res, () => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      const send = () => {
        try { res.write('event: snapshot\n'); res.write(`data: ${JSON.stringify(buildControlRoomOverview(db))}\n\n`); }
        catch (error) { res.write('event: error\n'); res.write(`data: ${JSON.stringify({ error: error.message })}\n\n`); }
      };
      send();
      const interval = setInterval(send, 30_000);
      req.on('close', () => clearInterval(interval));
    });
  });
  router.post('/api/control-room/resolve-incident', (req, res) => {
    requireRole('reviewer')(req, res, () => {
      const { diff_id: diffId, incident_id: incidentId } = req.body || {};
      if (diffId) {
        const diff = db.prepare('SELECT workspace_id FROM memory_diffs WHERE id=?').get(diffId);
        if (!diff) return json(res, 404, { error: 'Memory diff not found.' });
        if (!requireWorkspaceAccess(req, res, diff.workspace_id)) return;
      }
      if (incidentId) {
        const incident = db.prepare('SELECT workspace_id FROM lindymode_incidents WHERE incident_id=?').get(incidentId);
        if (!incident) return json(res, 404, { error: 'Lindymode incident not found.' });
        if (!requireWorkspaceAccess(req, res, incident.workspace_id)) return;
      }
      try { json(res, 200, resolveControlRoomIncident(db, { ...req.body, actor: authSnapshot(req) })); }
      catch (error) { json(res, /not found/i.test(error.message) ? 404 : 400, { error: error.message }); }
    });
  });
  router.post('/api/control-room/force-gate-pass', (req, res) => {
    requireRole('release_manager')(req, res, () => {
      if (!requireWorkspaceAccess(req, res, req.body?.workspace_id)) return;
      try { json(res, 201, forceControlRoomGatePass(db, { ...req.body, actor: authSnapshot(req) })); }
      catch (error) { json(res, /not found/i.test(error.message) ? 404 : 400, { error: error.message }); }
    });
  });
}
