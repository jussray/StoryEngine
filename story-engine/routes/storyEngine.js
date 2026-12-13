// routes/storyEngine.js

import { json } from '../lib/miniRouter.js';
import {
  PIPELINE_STAGES,
  parseStoryIntent,
  startStoryEngineRun,
  approveStoryEngineRun,
  getStoryEngineRun,
  listStoryEngineRuns,
  storyEngineBrainSnapshot,
  ensureStoryEngineSchema
} from '../lib/storyEngineOrchestrator.js';
import {
  ASSIST_MODES,
  getOperatorAssistDefault,
  setWorkspaceAssist,
  recordAssistContribution
} from '../lib/assistMode.js';
import {
  isHumanLedAssistMode,
  resolveStoryEngineAssistMode,
  startHumanLedStoryEngineRun
} from '../lib/storyEngineAssistAuthority.js';
import { ensureRuntimeDispatchSchema } from '../lib/runtimeDispatcher.js';
import { log } from '../models/eventModel.js';
import * as Story from '../models/storyModel.js';
import { requireWorkspaceAccess } from '../lib/securityContext.js';
import { canCreateWorkspace, workspaceCreationDenial } from '../lib/workspaceCreationAuthority.js';
import { refreshProjectMemory } from '../lib/projectMemory.js';

function cancelQueuedDispatch(db, dispatchId) {
  if (!dispatchId) return;
  db.prepare(`
    UPDATE runtime_dispatch_queue
    SET status='cancelled', completed_at=?
    WHERE dispatch_id=? AND status='queued'
  `).run(Date.now(), dispatchId);
}

function setRunRoleState(db, runId, status, activeAgent) {
  db.prepare(`
    UPDATE story_engine_runs
    SET status=?, current_stage='story_engine', active_agent=?, updated_at=?
    WHERE run_id=?
  `).run(status, activeAgent, Date.now(), runId);
}

function applyAssistMode(db, run, requestedMode) {
  const mode = requestedMode || getOperatorAssistDefault(db).default_assist_mode;
  const profile = setWorkspaceAssist(db, run.workspace_id, { assist_mode: mode });

  if (profile.assist_mode === 'writer') {
    cancelQueuedDispatch(db, run.dispatch_id);
    setRunRoleState(db, run.run_id, 'writer_active', 'Human');
    recordAssistContribution(db, {
      workspace_id: run.workspace_id,
      source: 'human',
      action: 'writer_workspace_started',
      metadata: { assist_mode: 'writer', run_id: run.run_id }
    });
  } else if (profile.assist_mode === 'co_writer') {
    cancelQueuedDispatch(db, run.dispatch_id);
    setRunRoleState(db, run.run_id, 'co_writer_ready', 'Human + L99');
    recordAssistContribution(db, {
      workspace_id: run.workspace_id,
      source: 'shared',
      action: 'co_writer_workspace_started',
      metadata: { assist_mode: 'co_writer', run_id: run.run_id }
    });
  } else if (profile.assist_mode === 'director') {
    recordAssistContribution(db, {
      workspace_id: run.workspace_id,
      source: 'l99',
      action: 'director_draft_requested',
      metadata: { assist_mode: 'director', run_id: run.run_id, ghost_draft_status: run.ghost_plan?.draft?.status }
    });
  } else if (profile.assist_mode === 'autonomous_studio') {
    recordAssistContribution(db, {
      workspace_id: run.workspace_id,
      source: 'l99',
      action: 'autonomous_pipeline_started',
      metadata: { assist_mode: 'autonomous_studio', run_id: run.run_id, stop_at: 'release_gate', ghost_draft_status: run.ghost_plan?.draft?.status }
    });
  }

  log(db, {
    workspace_id: run.workspace_id,
    mode: 'assist_mode',
    event_type: `assist.role.${profile.assist_mode}.activated`,
    payload: {
      run_id: run.run_id,
      permissions: profile.permissions,
      ghost_commands: run.ghost_plan?.ghost_commands || []
    }
  });

  const projectMemory = refreshProjectMemory(db, run.workspace_id, { reason: 'assist_authority_applied' });

  const roleState = {
    writer: { status: 'writer_active', current_stage: 'story_engine', active_agent: 'Human' },
    co_writer: { status: 'co_writer_ready', current_stage: 'story_engine', active_agent: 'Human + L99' },
    director: { status: run.status, current_stage: run.current_stage, active_agent: run.active_agent },
    autonomous_studio: { status: run.status, current_stage: run.current_stage, active_agent: run.active_agent }
  }[profile.assist_mode];

  return {
    ...run,
    ...roleState,
    assist_profile: profile,
    project_memory: {
      version: projectMemory.version,
      memory_hash: projectMemory.memory_hash
    }
  };
}

function authorizedWorkspaceIds(db, auth) {
  return new Set(Story.list(db, auth).map(item => item.workspace_id));
}

function scopedRuns(db, auth, limit) {
  const allowed = authorizedWorkspaceIds(db, auth);
  return listStoryEngineRuns(db, limit).filter(run => allowed.has(run.workspace_id));
}

function scopedBrain(db, auth) {
  const allowed = authorizedWorkspaceIds(db, auth);
  const brain = storyEngineBrainSnapshot(db);
  const recentRuns = brain.recent_runs.filter(run => allowed.has(run.workspace_id));
  const activeRuns = brain.active_runs.filter(run => allowed.has(run.workspace_id));
  const reports = (brain.blader_health?.reports || []).filter(report => allowed.has(report.workspace_id));
  const average = reports.length
    ? Math.round(reports.reduce((sum, item) => sum + Number(item.score || 0), 0) / reports.length)
    : 0;
  return {
    ...brain,
    recent_runs: recentRuns,
    active_runs: activeRuns,
    active_count: activeRuns.length,
    current: activeRuns[0] || recentRuns[0] || null,
    blader_health: {
      ...brain.blader_health,
      average_score: average,
      below_threshold_count: reports.filter(item => item.score < brain.blader_health.threshold).length,
      last_run: reports[0] || null,
      reports
    }
  };
}

export default function storyEngineRoutes(router, db) {
  ensureRuntimeDispatchSchema(db);

  router.get('/api/story-engine/options', (req, res) => {
    json(res, 200, {
      pipeline_stages: PIPELINE_STAGES,
      mediums: ['book', 'picture_book', 'movie', 'tv', 'song', 'podcast', 'game', 'comic', 'play', 'short_clip'],
      audiences: ['baby', 'child', 'eli5', 'eli10', 'middle_grade', 'teen', 'young_adult', 'adult'],
      story_kinds: ['adventure', 'fantasy', 'romance', 'mystery', 'horror', 'comedy', 'educational', 'science_fiction', 'historical', 'drama', 'thriller', 'other'],
      assist_modes: ASSIST_MODES,
      writing_providers: ['anthropic', 'openai', 'openrouter'],
      ghost_commands: storyEngineBrainSnapshot(db).ghost_commands
    });
  });

  router.post('/api/story-engine/intent', (req, res) => {
    try { json(res, 200, parseStoryIntent(req.body || {})); }
    catch (error) { json(res, 400, { error: error.message }); }
  });

  router.post('/api/story-engine/runs', async (req, res) => {
    if (!canCreateWorkspace(req.auth)) {
      return json(res, 403, { ...workspaceCreationDenial(req.auth), request_id: req.request_id });
    }
    try {
      const input = {
        ...(req.body || {}),
        tenant_id: req.auth?.tenant_id,
        actor_id: req.auth?.actor_id,
        role: req.auth?.role || 'creator'
      };
      const assistMode = resolveStoryEngineAssistMode(db, input.assist_mode);
      if (isHumanLedAssistMode(assistMode)) {
        const run = await startHumanLedStoryEngineRun(db, input, assistMode);
        return json(res, 201, run);
      }
      const run = await startStoryEngineRun(db, input);
      json(res, 201, applyAssistMode(db, run, assistMode));
    } catch (error) {
      json(res, 400, { error: error.message });
    }
  });

  router.get('/api/story-engine/runs', (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      json(res, 200, scopedRuns(db, req.auth, Number(url.searchParams.get('limit') || 50)));
    } catch (error) {
      json(res, 500, { error: error.message });
    }
  });

  router.get('/api/story-engine/workspaces/:workspace_id/latest-run', async (req, res) => {
    if (!requireWorkspaceAccess(req, res, req.params.workspace_id)) return;
    try {
      ensureStoryEngineSchema(db);
      const latest = db.prepare(`
        SELECT run_id
        FROM story_engine_runs
        WHERE workspace_id=?
        ORDER BY created_at DESC, rowid DESC
        LIMIT 1
      `).get(req.params.workspace_id);
      if (!latest) return json(res, 404, { error: 'No Story Engine run exists for this workspace.' });
      const run = await getStoryEngineRun(db, latest.run_id, { resume: false });
      if (!run) return json(res, 404, { error: 'Story Engine run not found.' });
      json(res, 200, run);
    } catch (error) {
      json(res, 500, { error: error.message });
    }
  });

  router.get('/api/story-engine/brain', (req, res) => {
    try { json(res, 200, scopedBrain(db, req.auth)); }
    catch (error) { json(res, 500, { error: error.message }); }
  });

  router.get('/api/story-engine/runs/:run_id', async (req, res) => {
    try {
      const run = await getStoryEngineRun(db, req.params.run_id, { resume: false });
      if (!run) return json(res, 404, { error: 'Story Engine run not found.' });
      if (!requireWorkspaceAccess(req, res, run.workspace_id)) return;
      json(res, 200, run);
    } catch (error) {
      json(res, 500, { error: error.message });
    }
  });

  router.post('/api/story-engine/runs/:run_id/approve', (req, res) => {
    const target = db.prepare('SELECT workspace_id FROM story_engine_runs WHERE run_id=?').get(req.params.run_id);
    if (!target) return json(res, 404, { error: 'Story Engine run not found.' });
    if (!requireWorkspaceAccess(req, res, target.workspace_id)) return;

    try { json(res, 200, approveStoryEngineRun(db, req.params.run_id)); }
    catch (error) { json(res, /not found/i.test(error.message) ? 404 : 400, { error: error.message }); }
  });

  router.post('/api/story-engine/runs/:run_id/resume', async (req, res) => {
    try {
      ensureStoryEngineSchema(db);
      const target = db.prepare('SELECT workspace_id, status FROM story_engine_runs WHERE run_id=?').get(req.params.run_id);
      if (!target) return json(res, 404, { error: 'Story Engine run not found.' });
      if (!requireWorkspaceAccess(req, res, target.workspace_id)) return;
      if (['writer_active', 'co_writer_ready'].includes(target.status)) {
        return json(res, 409, {
          error: 'Human-led Assist Mode does not permit autonomous pipeline resume.',
          code: 'ASSIST_AUTHORITY_BLOCKS_AUTONOMOUS_RESUME'
        });
      }
      const run = await getStoryEngineRun(db, req.params.run_id, { resume: true });
      json(res, 200, run);
    } catch (error) {
      json(res, 500, { error: error.message });
    }
  });
}
