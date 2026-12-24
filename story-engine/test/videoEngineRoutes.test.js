import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';
import { ensureVideoEngineSchema } from '../lib/videoEngine.js';

import { createRouter } from '../lib/miniRouter.js';
import videoEngineRoutes from '../routes/videoEngine.js';

function createResponse() {
  return {
    statusCode: null,
    headers: null,
    body: '',
    writableEnded: false,
    writeHead(statusCode, headers) {
      this.statusCode = statusCode;
      this.headers = headers;
    },
    end(body = '') {
      this.body = String(body);
      this.writableEnded = true;
    }
  };
}

test('workspace video-job route denies out-of-scope access without global middleware', () => {
  let databaseReads = 0;
  const db = {
    prepare() {
      databaseReads += 1;
      throw new Error('database must not be touched for denied workspace access');
    }
  };

  const router = createRouter();
  videoEngineRoutes(router, db);

  const req = {
    method: 'GET',
    url: '/api/workspaces/workspace-denied/video-jobs',
    headers: {},
    auth: {
      actor_id: 'scoped-test-actor',
      tenant_id: 'test-tenant',
      role: 'creator',
      workspace_ids: ['workspace-allowed']
    },
    request_id: 'route-local-guard-test'
  };
  const res = createResponse();

  router.handle(req, res);

  assert.equal(res.statusCode, 403);
  assert.equal(databaseReads, 0);
  assert.deepEqual(JSON.parse(res.body), {
    error: 'workspace_forbidden',
    workspace_id: 'workspace-denied',
    request_id: 'route-local-guard-test'
  });
});


test('open-render rejects unsupported mode before continuity or render-attempt mutation; preserves workspace denial', async () => {
  const db = new DatabaseSync(':memory:');
  const originalFetch = globalThis.fetch;
  let providerCalls = 0;
  globalThis.fetch = async () => { providerCalls++; throw Error('provider must not be contacted'); };
  try {
    ensureVideoEngineSchema(db);
    db.prepare("INSERT INTO story_video_jobs (job_id,workspace_id,source_revision_id,mode,quality,aspect_ratio,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)").run('test-job','workspace-allowed','source','draft','draft','16:9',1,1);
    const schemaBefore = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all();
    const jobBefore = db.prepare("SELECT * FROM story_video_jobs").all();
    const router = createRouter();
    videoEngineRoutes(router, db);
    for (const {mode, workspace, expected} of [
      {mode:'text-to-video',workspace:'workspace-allowed',expected:400},
      {mode:'unknown',workspace:'workspace-allowed',expected:400},
      {mode:'text-to-video',workspace:'workspace-denied',expected:403}
    ]) {
      const payload = JSON.stringify({shot_id:'test-shot',render_mode:mode});
      const req = Readable.from([Buffer.from(payload)]);
      Object.assign(req, {method:'POST',url:'/api/video-engine/jobs/test-job/open-render',
        headers:{'content-type':'application/json','content-length':String(Buffer.byteLength(payload))},
        auth:{actor_id:'scoped-test-actor',tenant_id:'test-tenant',role:'creator',workspace_ids:[workspace]},
        request_id:'open-mode-admission-regression'});
      const res = createResponse();
      const complete = new Promise(resolve => {
        const end = res.end.bind(res);
        res.end = body => { end(body); resolve(); };
      });
      router.handle(req, res);
      await complete;
      assert.equal(res.statusCode,expected);
      assert.equal(JSON.parse(res.body)[expected===403?'error':'code'],expected===403?'workspace_forbidden':'OPEN_RENDER_MODE_UNSUPPORTED');
      assert.deepEqual(db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all(),schemaBefore);
      assert.deepEqual(db.prepare("SELECT * FROM story_video_jobs").all(),jobBefore);
    }
    assert.equal(providerCalls,0);
  } finally {
    globalThis.fetch = originalFetch;
    db.close();
  }
});
