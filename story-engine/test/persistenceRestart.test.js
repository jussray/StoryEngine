import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const appDir = fileURLToPath(new URL('../', import.meta.url));

function runInFreshProcess(dbPath, source) {
  const output = execFileSync(process.execPath, ['--input-type=module', '--eval', source], {
    cwd: appDir,
    env: { ...process.env, NODE_ENV: 'test', L99_DB_PATH: dbPath },
    encoding: 'utf8',
    timeout: 15_000
  });
  return JSON.parse(output);
}

test('a real application SQLite row and storage witness survive a separate Node process', () => {
  const directory = mkdtempSync(join(tmpdir(), 'storyengine-local-restart-'));
  const dbPath = join(directory, 'l99.db');

  try {
    const first = runInFreshProcess(dbPath, [
      "import db from './config/db.js';",
      "import { ensurePersistenceWitness } from './lib/runtimeIdentity.js';",
      "db.exec('CREATE TABLE local_restart_proof (id TEXT PRIMARY KEY, marker TEXT NOT NULL)');",
      "db.prepare('INSERT INTO local_restart_proof VALUES (?, ?)').run('isolated-test', 'saved');",
      "console.log(JSON.stringify({ witness: ensurePersistenceWitness(process.env.L99_DB_PATH) }));",
      'db.close();'
    ].join('\n'));

    const second = runInFreshProcess(dbPath, [
      "import db from './config/db.js';",
      "import { ensurePersistenceWitness } from './lib/runtimeIdentity.js';",
      "const row = db.prepare('SELECT marker FROM local_restart_proof WHERE id = ?').get('isolated-test');",
      "console.log(JSON.stringify({ witness: ensurePersistenceWitness(process.env.L99_DB_PATH), marker: row?.marker }));",
      'db.close();'
    ].join('\n'));

    assert.match(first.witness, /^[0-9a-f-]{36}$/i);
    assert.deepEqual(second, { witness: first.witness, marker: 'saved' });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
