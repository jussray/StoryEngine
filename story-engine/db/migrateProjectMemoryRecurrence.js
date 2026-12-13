// Startup-only migration for the two known project-memory precursor shapes.
const TABLE = 'project_memory_versions';
const REPLACEMENT = 'project_memory_versions_rebuild';
const LEGACY = "CREATE TABLE project_memory_versions (\n  id INTEGER PRIMARY KEY AUTOINCREMENT,\n  workspace_id TEXT NOT NULL,\n  version INTEGER NOT NULL,\n  memory_hash TEXT NOT NULL,\n  snapshot_json TEXT NOT NULL,\n  reason TEXT NOT NULL DEFAULT 'refresh',\n  created_at INTEGER NOT NULL DEFAULT (unixepoch('now') * 1000),\n  UNIQUE(workspace_id, version),\n  UNIQUE(workspace_id, memory_hash)\n)";
const LAZY_LEGACY = LEGACY.replace(" DEFAULT (unixepoch('now') * 1000)", '');
const withoutHashUnique = sql => sql.replace(',\n  UNIQUE(workspace_id, memory_hash)', '');
const normalize = sql => sql.trim().replace(/\s+/g, ' ').replace('"project_memory_versions"', TABLE);
const valid = [LEGACY, LAZY_LEGACY];
const indexSql = 'CREATE INDEX idx_project_memory_workspace_version ON project_memory_versions(workspace_id, version DESC)';
const columns = 'id, workspace_id, version, memory_hash, snapshot_json, reason, created_at';

export function migrateProjectMemoryRecurrence(db) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const schema = db.prepare("SELECT sql FROM main.sqlite_schema WHERE type='table' AND name=?").get(TABLE)?.sql;
    if (!schema || valid.some(sql => normalize(withoutHashUnique(sql)) === normalize(schema))) {
      db.exec('COMMIT');
      return false;
    }
    const precursor = valid.find(sql => normalize(sql) === normalize(schema));
    if (!precursor) throw new Error('Unsupported project memory precursor schema');
    const dependencies = db.prepare("SELECT type, name, tbl_name, sql FROM main.sqlite_schema WHERE sql IS NOT NULL AND name != ?").all(TABLE);
    for (const item of dependencies) {
      if (item.tbl_name === TABLE && item.type === 'index' && normalize(item.sql) === normalize(indexSql)) continue;
      if (item.tbl_name === TABLE || /\bproject_memory_versions\b/i.test(item.sql)) {
        throw new Error('Unexpected project memory schema dependency');
      }
    }

    db.exec(withoutHashUnique(precursor).replace(TABLE, 'main.' + REPLACEMENT));
    db.exec(`
      INSERT INTO main.${REPLACEMENT} (${columns})
        SELECT ${columns} FROM main.${TABLE};
      INSERT INTO main.sqlite_sequence(name, seq)
        SELECT '${REPLACEMENT}', seq FROM main.sqlite_sequence
        WHERE name='${TABLE}'
          AND NOT EXISTS (SELECT 1 FROM main.sqlite_sequence WHERE name='${REPLACEMENT}');
      UPDATE main.sqlite_sequence
        SET seq=MAX(seq, COALESCE((SELECT seq FROM main.sqlite_sequence WHERE name='${TABLE}'), 0))
        WHERE name='${REPLACEMENT}';
    `);
    const differs = (left, right) => db.prepare(`
      SELECT 1 FROM (SELECT ${columns} FROM main.${left} EXCEPT SELECT ${columns} FROM main.${right}) LIMIT 1
    `).get();
    if (differs(TABLE, REPLACEMENT) || differs(REPLACEMENT, TABLE)) {
      throw new Error('Project memory migration did not preserve all rows');
    }
    db.exec(`
      DROP TABLE main.${TABLE};
      ALTER TABLE main.${REPLACEMENT} RENAME TO ${TABLE};
      ${indexSql};
      COMMIT;
    `);
    return true;
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}
