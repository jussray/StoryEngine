-- L99 Story Engine schema

CREATE TABLE IF NOT EXISTS stories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  genre TEXT,
  pitch TEXT,
  mode TEXT,
  tenant_id TEXT,
  created_by_actor_id TEXT,
  schema_version TEXT NOT NULL DEFAULT '1.0.0',
  created_at INTEGER NOT NULL DEFAULT (unixepoch('now') * 1000),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch('now') * 1000)
);

CREATE TABLE IF NOT EXISTS workspace_memberships (
  workspace_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'creator',
  created_at INTEGER NOT NULL,
  PRIMARY KEY (workspace_id, tenant_id, actor_id)
);

CREATE TABLE IF NOT EXISTS business_metric_observations (
  observation_id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  audience_segment TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL,
  account_id TEXT NOT NULL,
  page_id TEXT,
  content_id TEXT,
  condition TEXT NOT NULL DEFAULT 'context' CHECK(condition IN ('context','test','comparison')),
  published_at INTEGER,
  measurement_window_hours REAL CHECK(measurement_window_hours IS NULL OR measurement_window_hours > 0),
  metric_name TEXT NOT NULL,
  metric_value REAL,
  value_state TEXT NOT NULL CHECK(value_state IN ('observed','missing')),
  unit TEXT NOT NULL,
  observed_at INTEGER NOT NULL,
  imported_at INTEGER NOT NULL,
  historical INTEGER NOT NULL DEFAULT 0,
  provenance_json TEXT NOT NULL DEFAULT '{}',
  raw_row_hash TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS outlines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id TEXT NOT NULL UNIQUE,
  content TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch('now') * 1000),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch('now') * 1000)
);

CREATE TABLE IF NOT EXISTS chapters (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id TEXT NOT NULL,
  chapter_id TEXT,
  title TEXT NOT NULL,
  content TEXT,
  text TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'Drafted',
  position INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL DEFAULT (unixepoch('now') * 1000),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch('now') * 1000),
  UNIQUE(workspace_id, chapter_id)
);

CREATE TABLE IF NOT EXISTS movie_beats (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id TEXT NOT NULL,
  chapter_id INTEGER,
  act TEXT NOT NULL DEFAULT 'I',
  beat TEXT,
  title TEXT,
  logline TEXT,
  sources TEXT DEFAULT '[]',
  position INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL DEFAULT (unixepoch('now') * 1000),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch('now') * 1000)
);

CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id TEXT NOT NULL,
  mode TEXT,
  schema_version TEXT DEFAULT '1.0.0',
  client_tier TEXT DEFAULT 'small',
  event_type TEXT NOT NULL,
  payload TEXT,
  duration_ms INTEGER,
  rollback INTEGER NOT NULL DEFAULT 0,
  snapshot_trust_status TEXT DEFAULT 'snapshot_plus_delta',
  created_at INTEGER NOT NULL DEFAULT (unixepoch('now') * 1000)
);

CREATE TABLE IF NOT EXISTS lindymode_state (
  workspace_id TEXT PRIMARY KEY,
  summary TEXT DEFAULT '',
  pov TEXT DEFAULT '',
  arc_stage TEXT DEFAULT '',
  token_budget INTEGER DEFAULT 0,
  state_json TEXT NOT NULL DEFAULT '{}',
  version INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL DEFAULT (unixepoch('now') * 1000)
);

CREATE TABLE IF NOT EXISTS lindymode_incidents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  incident_id TEXT NOT NULL UNIQUE,
  correlation_id TEXT NOT NULL,
  parent_event_id TEXT,
  workspace_id TEXT NOT NULL,
  chapter_id INTEGER,
  event_type TEXT NOT NULL,
  severity TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  reason TEXT NOT NULL,
  drift_score REAL NOT NULL DEFAULT 0,
  details_json TEXT NOT NULL DEFAULT '{}',
  recovery_action TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch('now') * 1000),
  resolved_at INTEGER
);

CREATE TABLE IF NOT EXISTS ooda_decisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  decision_id TEXT NOT NULL UNIQUE,
  workspace_id TEXT NOT NULL,
  action TEXT NOT NULL,
  readiness TEXT NOT NULL,
  confidence_score INTEGER NOT NULL,
  reasons_json TEXT NOT NULL DEFAULT '[]',
  recovery_plan_json TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL DEFAULT (unixepoch('now') * 1000)
);

CREATE TABLE IF NOT EXISTS release_audits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  audit_id TEXT NOT NULL UNIQUE,
  workspace_id TEXT NOT NULL,
  result TEXT NOT NULL,
  confidence_score INTEGER NOT NULL,
  checks_json TEXT NOT NULL DEFAULT '[]',
  blockers_json TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL DEFAULT (unixepoch('now') * 1000)
);

CREATE TABLE IF NOT EXISTS release_attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  attempt_id TEXT NOT NULL UNIQUE,
  workspace_id TEXT NOT NULL,
  operation TEXT NOT NULL,
  gate_status TEXT,
  gate_audit_id TEXT,
  status TEXT NOT NULL DEFAULT 'created',
  result_json TEXT NOT NULL DEFAULT '{}',
  error TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch('now') * 1000),
  completed_at INTEGER
);

CREATE TABLE IF NOT EXISTS ooda_episodes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  episode_id TEXT NOT NULL UNIQUE,
  workspace_id TEXT NOT NULL,
  correlation_id TEXT,
  trigger_type TEXT NOT NULL,
  severity TEXT NOT NULL,
  recovery_action TEXT,
  outcome TEXT NOT NULL DEFAULT 'unknown',
  confidence_before INTEGER,
  confidence_after INTEGER,
  evidence_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL DEFAULT (unixepoch('now') * 1000),
  completed_at INTEGER
);

CREATE TABLE IF NOT EXISTS ooda_risk_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  snapshot_id TEXT NOT NULL UNIQUE,
  workspace_id TEXT NOT NULL,
  confidence_score INTEGER NOT NULL,
  drift_score REAL NOT NULL DEFAULT 0,
  p99 INTEGER NOT NULL DEFAULT 0,
  rollback_rate REAL NOT NULL DEFAULT 0,
  predicted_risk TEXT NOT NULL,
  prediction_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL DEFAULT (unixepoch('now') * 1000)
);

CREATE TABLE IF NOT EXISTS ooda_recovery_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL UNIQUE,
  workspace_id TEXT NOT NULL,
  incident_id TEXT,
  strategy TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'planned',
  reversible INTEGER NOT NULL DEFAULT 1,
  before_json TEXT NOT NULL DEFAULT '{}',
  after_json TEXT NOT NULL DEFAULT '{}',
  validation_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL DEFAULT (unixepoch('now') * 1000),
  completed_at INTEGER
);

CREATE TABLE IF NOT EXISTS studio_ideas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  idea_id TEXT NOT NULL UNIQUE,
  workspace_id TEXT,
  niche TEXT NOT NULL,
  audience TEXT,
  title TEXT NOT NULL,
  premise TEXT NOT NULL,
  target_audience TEXT NOT NULL,
  problem_solved TEXT NOT NULL,
  why_it_sells TEXT NOT NULL,
  market_score INTEGER NOT NULL,
  originality_score INTEGER NOT NULL,
  series_potential INTEGER NOT NULL,
  movie_potential INTEGER NOT NULL,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  selected INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL DEFAULT (unixepoch('now') * 1000)
);

CREATE TABLE IF NOT EXISTS studio_architectures (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  architecture_id TEXT NOT NULL UNIQUE,
  workspace_id TEXT NOT NULL UNIQUE,
  idea_id TEXT,
  title TEXT NOT NULL,
  genre TEXT,
  audience TEXT,
  structure_json TEXT NOT NULL,
  validation_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'draft',
  version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL DEFAULT (unixepoch('now') * 1000),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch('now') * 1000)
);

CREATE TABLE IF NOT EXISTS story_genomes (
  workspace_id TEXT PRIMARY KEY,
  genome_json TEXT NOT NULL DEFAULT '{}',
  version INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL DEFAULT (unixepoch('now') * 1000)
);

CREATE TABLE IF NOT EXISTS story_genome_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  genome_hash TEXT NOT NULL,
  genome_json TEXT NOT NULL DEFAULT '{}',
  source TEXT NOT NULL DEFAULT 'unknown',
  created_at INTEGER NOT NULL DEFAULT (unixepoch('now') * 1000),
  UNIQUE(workspace_id, version)
);
CREATE TABLE IF NOT EXISTS project_memory_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  memory_hash TEXT NOT NULL,
  snapshot_json TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT 'refresh',
  created_at INTEGER NOT NULL DEFAULT (unixepoch('now') * 1000),
  UNIQUE(workspace_id, version)
);

CREATE TABLE IF NOT EXISTS memory_characters (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id TEXT NOT NULL,
  char_id TEXT NOT NULL,
  name TEXT NOT NULL,
  role TEXT,
  status TEXT NOT NULL DEFAULT 'alive',
  location TEXT,
  arc_stage TEXT,
  traits TEXT NOT NULL DEFAULT '[]',
  data_json TEXT NOT NULL DEFAULT '{}',
  first_chapter INTEGER,
  last_chapter INTEGER,
  version INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL DEFAULT (unixepoch('now') * 1000),
  UNIQUE(workspace_id, char_id)
);

CREATE TABLE IF NOT EXISTS memory_locations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id TEXT NOT NULL,
  loc_id TEXT NOT NULL,
  name TEXT NOT NULL,
  type TEXT,
  description TEXT,
  data_json TEXT NOT NULL DEFAULT '{}',
  version INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL DEFAULT (unixepoch('now') * 1000),
  UNIQUE(workspace_id, loc_id)
);

CREATE TABLE IF NOT EXISTS memory_relationships (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id TEXT NOT NULL,
  relationship_id TEXT NOT NULL,
  char_a TEXT NOT NULL,
  char_b TEXT NOT NULL,
  rel_type TEXT NOT NULL,
  strength REAL NOT NULL DEFAULT 1.0,
  notes TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL DEFAULT (unixepoch('now') * 1000),
  UNIQUE(workspace_id, relationship_id)
);

CREATE TABLE IF NOT EXISTS memory_lore (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id TEXT NOT NULL,
  lore_id TEXT NOT NULL,
  category TEXT NOT NULL,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  canonical INTEGER NOT NULL DEFAULT 1,
  version INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL DEFAULT (unixepoch('now') * 1000),
  UNIQUE(workspace_id, lore_id)
);

CREATE TABLE IF NOT EXISTS memory_objects (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id TEXT NOT NULL,
  obj_id TEXT NOT NULL,
  name TEXT NOT NULL,
  type TEXT,
  holder TEXT,
  location TEXT,
  data_json TEXT NOT NULL DEFAULT '{}',
  version INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL DEFAULT (unixepoch('now') * 1000),
  UNIQUE(workspace_id, obj_id)
);

CREATE TABLE IF NOT EXISTS memory_timeline (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id TEXT NOT NULL,
  timeline_id TEXT NOT NULL,
  event_label TEXT NOT NULL,
  story_time TEXT NOT NULL,
  chapter_id INTEGER,
  description TEXT,
  position INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL DEFAULT (unixepoch('now') * 1000),
  UNIQUE(workspace_id, timeline_id)
);

CREATE TABLE IF NOT EXISTS memory_diffs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  diff_id TEXT UNIQUE,
  workspace_id TEXT NOT NULL,
  chapter_id INTEGER,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  field TEXT NOT NULL,
  old_value TEXT,
  new_value TEXT,
  conflict INTEGER NOT NULL DEFAULT 0,
  resolved INTEGER NOT NULL DEFAULT 0,
  resolution TEXT,
  source TEXT NOT NULL DEFAULT 'system',
  created_at INTEGER NOT NULL DEFAULT (unixepoch('now') * 1000),
  resolved_at INTEGER
);

CREATE TABLE IF NOT EXISTS engine_memory_episodes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  episode_id TEXT NOT NULL UNIQUE,
  workspace_id TEXT NOT NULL,
  chapter_id INTEGER,
  prompt_hash TEXT,
  prompt_summary TEXT,
  lindy_classification TEXT,
  lindy_score REAL,
  ooda_action TEXT,
  ooda_confidence INTEGER,
  redteam_passed INTEGER NOT NULL DEFAULT 0,
  redteam_issues_json TEXT NOT NULL DEFAULT '[]',
  runtime_steps_json TEXT NOT NULL DEFAULT '[]',
  gate_result TEXT,
  gate_blockers_json TEXT NOT NULL DEFAULT '[]',
  user_accepted INTEGER,
  confidence_before REAL,
  confidence_after REAL,
  lessons_json TEXT NOT NULL DEFAULT '[]',
  repeated_mistake INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL DEFAULT (unixepoch('now') * 1000),
  completed_at INTEGER
);

CREATE TABLE IF NOT EXISTS autonomous_runtime_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL UNIQUE,
  correlation_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  chapter_id INTEGER,
  trigger_type TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'running',
  steps_json TEXT NOT NULL DEFAULT '[]',
  result_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL DEFAULT (unixepoch('now') * 1000),
  completed_at INTEGER
);

CREATE TABLE IF NOT EXISTS event_compaction_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  compaction_id TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL,
  cutoff_at INTEGER NOT NULL,
  keep_ms INTEGER NOT NULL,
  compacted_groups INTEGER NOT NULL DEFAULT 0,
  deleted_events INTEGER NOT NULL DEFAULT 0,
  skipped_groups INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch('now') * 1000),
  completed_at INTEGER
);

CREATE TABLE IF NOT EXISTS compacted_event_episodes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  compaction_id TEXT NOT NULL,
  correlation_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  event_count INTEGER NOT NULL,
  first_event_at INTEGER NOT NULL,
  last_event_at INTEGER NOT NULL,
  summary_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL DEFAULT (unixepoch('now') * 1000),
  UNIQUE(correlation_id, first_event_at, last_event_at)
);

CREATE INDEX IF NOT EXISTS idx_project_memory_workspace_version ON project_memory_versions(workspace_id, version DESC);
CREATE INDEX IF NOT EXISTS idx_workspace_memberships_actor ON workspace_memberships(tenant_id, actor_id, workspace_id);
CREATE INDEX IF NOT EXISTS idx_stories_tenant ON stories(tenant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_business_metrics_workspace_time ON business_metric_observations(workspace_id, observed_at DESC);
CREATE INDEX IF NOT EXISTS idx_business_metrics_source ON business_metric_observations(source, account_id, page_id, observed_at DESC);
CREATE INDEX IF NOT EXISTS idx_events_workspace ON events(workspace_id);
CREATE INDEX IF NOT EXISTS idx_events_created ON events(created_at);
CREATE INDEX IF NOT EXISTS idx_events_mode_created ON events(mode, created_at);
CREATE INDEX IF NOT EXISTS idx_events_type_created ON events(event_type);
CREATE INDEX IF NOT EXISTS idx_chapters_workspace ON chapters(workspace_id);
CREATE INDEX IF NOT EXISTS idx_beats_workspace ON movie_beats(workspace_id);
CREATE INDEX IF NOT EXISTS idx_lindy_incidents_workspace ON lindymode_incidents(workspace_id, created_at);
CREATE INDEX IF NOT EXISTS idx_lindy_incidents_correlation ON lindymode_incidents(correlation_id);
CREATE INDEX IF NOT EXISTS idx_ooda_decisions_workspace ON ooda_decisions(workspace_id, created_at);
CREATE INDEX IF NOT EXISTS idx_release_audits_workspace ON release_audits(workspace_id, created_at);
CREATE INDEX IF NOT EXISTS idx_release_attempts_workspace ON release_attempts(workspace_id, created_at);
CREATE INDEX IF NOT EXISTS idx_release_attempts_operation ON release_attempts(operation, status);
CREATE INDEX IF NOT EXISTS idx_ooda_episodes_workspace ON ooda_episodes(workspace_id, created_at);
CREATE INDEX IF NOT EXISTS idx_ooda_episodes_trigger ON ooda_episodes(trigger_type, outcome);
CREATE INDEX IF NOT EXISTS idx_ooda_risk_workspace ON ooda_risk_snapshots(workspace_id, created_at);
CREATE INDEX IF NOT EXISTS idx_ooda_recovery_workspace ON ooda_recovery_runs(workspace_id, created_at);
CREATE INDEX IF NOT EXISTS idx_studio_ideas_workspace ON studio_ideas(workspace_id, created_at);
CREATE INDEX IF NOT EXISTS idx_studio_ideas_niche ON studio_ideas(niche, market_score);
CREATE INDEX IF NOT EXISTS idx_studio_ideas_selected ON studio_ideas(selected, created_at);
CREATE INDEX IF NOT EXISTS idx_studio_architectures_workspace ON studio_architectures(workspace_id, updated_at);
CREATE INDEX IF NOT EXISTS idx_studio_architectures_idea ON studio_architectures(idea_id);
CREATE INDEX IF NOT EXISTS idx_story_genome_versions_workspace ON story_genome_versions(workspace_id, version DESC);
CREATE INDEX IF NOT EXISTS idx_memory_characters_workspace ON memory_characters(workspace_id);
CREATE INDEX IF NOT EXISTS idx_memory_locations_workspace ON memory_locations(workspace_id);
CREATE INDEX IF NOT EXISTS idx_memory_relationships_workspace ON memory_relationships(workspace_id);
CREATE INDEX IF NOT EXISTS idx_memory_lore_workspace ON memory_lore(workspace_id, category);
CREATE INDEX IF NOT EXISTS idx_memory_objects_workspace ON memory_objects(workspace_id);
CREATE INDEX IF NOT EXISTS idx_memory_timeline_workspace ON memory_timeline(workspace_id, position);
CREATE INDEX IF NOT EXISTS idx_memory_diffs_workspace ON memory_diffs(workspace_id, created_at);
CREATE INDEX IF NOT EXISTS idx_memory_diffs_conflict ON memory_diffs(conflict, resolved);
CREATE INDEX IF NOT EXISTS idx_engine_memory_workspace ON engine_memory_episodes(workspace_id, created_at);
CREATE INDEX IF NOT EXISTS idx_engine_memory_gate ON engine_memory_episodes(gate_result, created_at);
CREATE INDEX IF NOT EXISTS idx_engine_memory_mistakes ON engine_memory_episodes(repeated_mistake, created_at);
CREATE INDEX IF NOT EXISTS idx_runtime_runs_workspace ON autonomous_runtime_runs(workspace_id, created_at);
CREATE INDEX IF NOT EXISTS idx_runtime_runs_correlation ON autonomous_runtime_runs(correlation_id);
CREATE INDEX IF NOT EXISTS idx_compacted_events_correlation ON compacted_event_episodes(correlation_id);
CREATE INDEX IF NOT EXISTS idx_compaction_runs_created ON event_compaction_runs(created_at);
