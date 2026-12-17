import test from 'node:test';
import assert from 'node:assert/strict';
import movieRoutes from '../routes/movie.js';

function setup() {
  const routes = new Map();
  const router = {
    get(path, ...handlers) { routes.set('GET ' + path, handlers); },
    post(path, ...handlers) { routes.set('POST ' + path, handlers); },
    put(path, ...handlers) { routes.set('PUT ' + path, handlers); },
    delete(path, ...handlers) { routes.set('DELETE ' + path, handlers); }
  };
  const db = {
    prepare() { throw new Error('Unauthorized request reached database'); },
    transaction() { throw new Error('Unauthorized request reached transaction'); }
  };
  movieRoutes(router, db);
  return routes;
}
function response() {
  return {
    status: null, body: null, writableEnded: false,
    setHeader() {},
    writeHead(status) { this.status = status; },
    end(body) { this.writableEnded = true; this.body = JSON.parse(body); }
  };
}
function invoke(routes, method, path) {
  const res = response();
  const handlers = routes.get(method + ' ' + path);
  assert.ok(handlers?.length, 'Expected a registered route');
  const req = {
    params: { workspace_id: 'foreign-workspace' }, body: {},
    request_id: 'movie-authorization-test',
    auth: { actor_id: 'actor-a', tenant_id: 'tenant-a', role: 'creator', workspace_ids: ['allowed-workspace'] }
  };
  let index = 0;
  const next = () => {
    const handler = handlers[index++];
    if (handler) handler(req, res, next);
  };
  next();
  return res;
}
test('movie beat listing denies foreign workspace before database read', () => {
  const res = invoke(setup(), 'GET', '/api/movie/beats/:workspace_id');
  assert.equal(res.status, 403);
  assert.equal(res.body.error, 'workspace_forbidden');
});
test('movie beat generation denies foreign workspace before release side effects', () => {
  const res = invoke(setup(), 'POST', '/api/movie/beats/generate/:workspace_id');
  assert.equal(res.status, 403);
  assert.equal(res.body.error, 'workspace_forbidden');
});

import { DatabaseSync } from 'node:sqlite';
import { generateBeats, updateBeat } from '../models/movieModel.js';

test('regeneration preserves existing beat identity and manual logline', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`CREATE TABLE chapters (id INTEGER PRIMARY KEY, workspace_id TEXT, title TEXT, position INTEGER);
      CREATE TABLE movie_beats (id INTEGER PRIMARY KEY AUTOINCREMENT, workspace_id TEXT, chapter_id INTEGER, act TEXT, beat TEXT, logline TEXT, position INTEGER, created_at INTEGER, updated_at INTEGER);
      INSERT INTO chapters VALUES (1, 'a', 'Opening', 0), (2, 'b', 'Other', 0);`);
    const [first] = generateBeats(db, 'a');
    const [other] = generateBeats(db, 'b');
    updateBeat(db, first.id, { logline: 'Creator approved logline' });
    db.exec("INSERT INTO chapters VALUES (3, 'a', 'Next', 1)");
    const beats = generateBeats(db, 'a');
    assert.equal(beats.length, 2);
    assert.equal(beats[0].id, first.id);
    assert.equal(beats[0].logline, 'Creator approved logline');
    assert.equal(generateBeats(db, 'b')[0].id, other.id);
  } finally { db.close(); }
});
