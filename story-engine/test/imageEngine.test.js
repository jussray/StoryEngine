import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import {
  createImageGenerationJob,
  getImageGenerationFile,
  getImageGenerationJob,
  getWorkspaceCover,
  imageEngineOverview,
  listResumableImageJobs,
  pollImageGenerationJob,
  trustedProviderApiBase,
  submitImageGenerationJob
} from '../lib/imageEngine.js';
import { createMemoryEntity, updateMemoryEntity } from '../lib/memoryEngine.js';

const schema = readFileSync(new URL('../db/schema.sql', import.meta.url), 'utf8');
const PNG_BYTES = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64');
const PNG_HASH = createHash('sha256').update(PNG_BYTES).digest('hex');

const storageDir = mkdtempSync(join(tmpdir(), 'l99-image-engine-'));
process.env.L99_IMAGE_OUTPUT_DIR = storageDir;

function fixtureDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(schema);
  db.prepare(`INSERT INTO stories (workspace_id, title, genre, pitch) VALUES (?, ?, ?, ?)`)
    .run('workspace_image_test', 'The Lantern Door', 'fantasy', 'A child finds a door that only appears during storms.');
  return db;
}

function withToken(run) {
  const prior = process.env.REPLICATE_API_TOKEN;
  process.env.REPLICATE_API_TOKEN = 'test-token';
  return run().finally(() => {
    if (prior === undefined) delete process.env.REPLICATE_API_TOKEN;
    else process.env.REPLICATE_API_TOKEN = prior;
  });
}

function withoutToken(run) {
  const prior = process.env.REPLICATE_API_TOKEN;
  delete process.env.REPLICATE_API_TOKEN;
  return run().finally(() => {
    if (prior !== undefined) process.env.REPLICATE_API_TOKEN = prior;
  });
}

// Scripted Replicate stand-in. Counts prediction creates so tests can prove
// the no-duplicate-billing law; poll outcomes are scripted per test.
function fakeReplicate({ pollScript = ['succeeded'], downloadFails = false } = {}) {
  const calls = { creates: 0, polls: 0, downloads: 0 };
  let pollIndex = 0;
  const fetchImpl = async (url, options = {}) => {
    const href = String(url);
    if (href.includes('/v1/models/') && options.method === 'POST') {
      calls.creates += 1;
      return { ok: true, status: 201, json: async () => ({ id: 'pred_test_1', status: 'starting' }) };
    }
    if (href.includes('/v1/predictions/')) {
      calls.polls += 1;
      const status = pollScript[Math.min(pollIndex++, pollScript.length - 1)];
      if (status === 'succeeded') {
        return { ok: true, status: 200, json: async () => ({ id: 'pred_test_1', status, output: ['https://replicate.delivery/test/output.png'] }) };
      }
      if (status === 'failed') {
        return { ok: true, status: 200, json: async () => ({ id: 'pred_test_1', status, error: 'content flagged' }) };
      }
      return { ok: true, status: 200, json: async () => ({ id: 'pred_test_1', status }) };
    }
    if (href === 'https://replicate.delivery/test/output.png') {
      calls.downloads += 1;
      if (downloadFails && calls.downloads === 1) return { ok: false, status: 500, arrayBuffer: async () => new ArrayBuffer(0) };
      return { ok: true, status: 200, arrayBuffer: async () => PNG_BYTES.buffer.slice(PNG_BYTES.byteOffset, PNG_BYTES.byteOffset + PNG_BYTES.byteLength) };
    }
    throw new Error(`Unexpected fetch: ${href}`);
  };
  return { fetchImpl, calls };
}

test('cover job composes its prompt from the story, project memory, and canon style contract', () => {
  const db = fixtureDb();
  try {
    createMemoryEntity(db, 'workspace_image_test', 'characters', {
      char_id: 'mina',
      name: 'Mina Vale',
      role: 'protagonist',
      traits: ['yellow raincoat', 'brass lantern'],
      data_json: {
        appearance: 'A freckled child with dark curls and storm-bright eyes.'
      }
    });
    const job = createImageGenerationJob(db, { workspace_id: 'workspace_image_test', purpose: 'book_cover', visual_style: 'sunset_lotus' });
    assert.equal(job.status, 'queued');
    assert.equal(job.reused, false);
    assert.match(job.prompt, /The Lantern Door/);
    assert.match(job.prompt, /Mina Vale/);
    assert.match(job.prompt, /yellow raincoat/);
    assert.match(job.prompt, /brass lantern/);
    assert.match(job.prompt, /freckled child/);
    assert.match(job.prompt, /Project memory constraints/);
    assert.doesNotMatch(job.prompt, /Project memory v\d+/);
    assert.match(job.prompt, /sunset-lotus artwork world/);
    assert.match(job.negative_prompt, /no generic stock look/);
    assert.equal(job.aspect_ratio, '2:3');
    assert.ok(job.fingerprint.length === 64);
    assert.equal(job.estimated_cost_usd, 0.003);
    assert.equal(job.receipt.project_memory.version, 1);
    assert.match(job.receipt.project_memory.memory_hash, /^sha256:/);
  } finally { db.close(); }
});

test('project-memory changes invalidate image dedupe even when the explicit request is unchanged', () => {
  const db = fixtureDb();
  try {
    const input = {
      workspace_id: 'workspace_image_test',
      purpose: 'story_image',
      visual_style: 'soft_cinematic_bookish',
      prompt: 'Mina stands at the glowing door.'
    };
    const first = createImageGenerationJob(db, input);
    assert.equal(first.reused, false);
    assert.equal(first.receipt.project_memory.version, 1);

    createMemoryEntity(db, 'workspace_image_test', 'locations', {
      loc_id: 'violet-door',
      name: 'Violet Door',
      type: 'threshold',
      description: 'A luminous violet door appears only during storms.'
    });

    const second = createImageGenerationJob(db, input);
    assert.equal(second.reused, false);
    assert.equal(second.receipt.project_memory.version, 2);
    assert.notEqual(second.receipt.project_memory.memory_hash, first.receipt.project_memory.memory_hash);
    assert.notEqual(second.fingerprint, first.fingerprint);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM story_image_jobs').get().count, 2);
  } finally {
    db.close();
  }
});


test('semantic A → B → A memory recurrence reuses the original image job', () => {
  const db = fixtureDb();
  try {
    createMemoryEntity(db, 'workspace_image_test', 'locations', {
      loc_id: 'violet-door',
      name: 'Violet Door',
      type: 'threshold',
      description: 'A luminous violet door appears only during storms.'
    });
    const input = {
      workspace_id: 'workspace_image_test',
      purpose: 'story_image',
      visual_style: 'soft_cinematic_bookish',
      prompt: 'Mina stands at the glowing door.'
    };

    const first = createImageGenerationJob(db, input);
    assert.equal(first.reused, false);
    assert.equal(first.receipt.project_memory.version, 1);
    const firstHash = first.receipt.project_memory.memory_hash;
    const firstPrompt = first.prompt;

    updateMemoryEntity(db, 'workspace_image_test', 'locations', 'violet-door', {
      description: 'The violet door is sealed behind a wall of rain.'
    });
    const changed = createImageGenerationJob(db, input);
    assert.equal(changed.reused, false);
    assert.equal(changed.receipt.project_memory.version, 2);
    assert.notEqual(changed.receipt.project_memory.memory_hash, firstHash);
    assert.notEqual(changed.fingerprint, first.fingerprint);

    updateMemoryEntity(db, 'workspace_image_test', 'locations', 'violet-door', {
      description: 'A luminous violet door appears only during storms.'
    });
    const returned = createImageGenerationJob(db, input);
    assert.equal(returned.reused, true);
    assert.equal(returned.job_id, first.job_id);
    assert.equal(returned.fingerprint, first.fingerprint);
    assert.equal(returned.prompt, firstPrompt);
    assert.equal(returned.receipt.project_memory.memory_hash, firstHash);
    // The reused job retains the receipt of the original semantically identical generation.
    assert.equal(returned.receipt.project_memory.version, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM story_image_jobs').get().count, 2);
  } finally {
    db.close();
  }
});

test('identical generation requests dedupe on the fingerprint — never a second paid prediction', async () => {
  const db = fixtureDb();
  try {
    const input = { workspace_id: 'workspace_image_test', purpose: 'book_cover', visual_style: 'noir_gold_counsel' };
    const first = createImageGenerationJob(db, input);
    const second = createImageGenerationJob(db, input);
    assert.equal(second.reused, true);
    assert.equal(second.job_id, first.job_id);
    const rows = db.prepare('SELECT COUNT(*) AS n FROM story_image_jobs').get();
    assert.equal(rows.n, 1);
    await withToken(async () => {
      const fake = fakeReplicate();
      await submitImageGenerationJob(db, first.job_id, { fetchImpl: fake.fetchImpl });
      // Resubmits and polls resume the SAME prediction; creates stay at 1.
      await submitImageGenerationJob(db, first.job_id, { fetchImpl: fake.fetchImpl });
      await pollImageGenerationJob(db, first.job_id, { fetchImpl: fake.fetchImpl });
      assert.equal(fake.calls.creates, 1);
    });
  } finally { db.close(); }
});

test('submit without a provider token fails closed as provider_unconfigured', async () => {
  const db = fixtureDb();
  try {
    const job = createImageGenerationJob(db, { workspace_id: 'workspace_image_test' });
    const submitted = await withoutToken(() => submitImageGenerationJob(db, job.job_id, { fetchImpl: async () => { throw new Error('must not be called'); } }));
    assert.equal(submitted.status, 'provider_unconfigured');
    assert.equal(submitted.provider_prediction_id, null);
    assert.equal(submitted.error.code, 'REPLICATE_NOT_CONFIGURED');
  } finally { db.close(); }
});

test('the prediction id is persisted before polling and survives as the resume handle', async () => {
  const db = fixtureDb();
  try {
    const job = createImageGenerationJob(db, { workspace_id: 'workspace_image_test' });
    await withToken(async () => {
      const fake = fakeReplicate({ pollScript: ['processing', 'processing'] });
      const submitted = await submitImageGenerationJob(db, job.job_id, { fetchImpl: fake.fetchImpl });
      assert.equal(submitted.provider_prediction_id, 'pred_test_1');
      assert.equal(submitted.status, 'processing');
      const polled = await pollImageGenerationJob(db, job.job_id, { fetchImpl: fake.fetchImpl });
      assert.equal(polled.status, 'processing');
      // A restart sees the same durable in-flight job, resumable by polling.
      const resumable = listResumableImageJobs(db);
      assert.equal(resumable.length, 1);
      assert.equal(resumable[0].provider_prediction_id, 'pred_test_1');
    });
  } finally { db.close(); }
});

test('a succeeded prediction is copied to durable storage and hash-verified before success is reported', async () => {
  const db = fixtureDb();
  try {
    const job = createImageGenerationJob(db, { workspace_id: 'workspace_image_test', visual_style: 'sunset_lotus' });
    await withToken(async () => {
      const fake = fakeReplicate();
      await submitImageGenerationJob(db, job.job_id, { fetchImpl: fake.fetchImpl });
      const done = await pollImageGenerationJob(db, job.job_id, { fetchImpl: fake.fetchImpl });
      assert.equal(done.status, 'succeeded');
      assert.equal(done.content_hash, PNG_HASH);
      assert.ok(done.storage_path.startsWith(storageDir));
      assert.ok(existsSync(done.storage_path));
      assert.equal(readFileSync(done.storage_path).length, PNG_BYTES.length);
      assert.equal(done.receipt.provider_prediction_id, 'pred_test_1');
      assert.equal(done.receipt.content_hash, PNG_HASH);
      assert.equal(done.receipt.project_memory.version, job.receipt.project_memory.version);
      assert.equal(done.receipt.project_memory.memory_hash, job.receipt.project_memory.memory_hash);
      const artifact = db.prepare('SELECT * FROM story_artifacts WHERE artifact_id=?').get(done.artifact_id);
      assert.equal(artifact.kind, 'generated_image');
      assert.equal(artifact.content_hash, PNG_HASH);
      const cover = getWorkspaceCover(db, 'workspace_image_test');
      assert.equal(cover.job_id, job.job_id);
      const file = getImageGenerationFile(db, job.job_id);
      assert.equal(file.content_type, 'image/png');
    });
  } finally { db.close(); }
});

test('a failed copy lands in copy_failed and the same prediction completes on the next poll', async () => {
  const db = fixtureDb();
  try {
    const job = createImageGenerationJob(db, { workspace_id: 'workspace_image_test' });
    await withToken(async () => {
      const fake = fakeReplicate({ downloadFails: true });
      await submitImageGenerationJob(db, job.job_id, { fetchImpl: fake.fetchImpl });
      const copyFailed = await pollImageGenerationJob(db, job.job_id, { fetchImpl: fake.fetchImpl });
      assert.equal(copyFailed.status, 'copy_failed');
      assert.equal(copyFailed.error.code, 'IMAGE_COPY_FAILED');
      const done = await pollImageGenerationJob(db, job.job_id, { fetchImpl: fake.fetchImpl });
      assert.equal(done.status, 'succeeded');
      assert.equal(fake.calls.creates, 1);
    });
  } finally { db.close(); }
});

test('a failed prediction marks the job failed with the provider error', async () => {
  const db = fixtureDb();
  try {
    const job = createImageGenerationJob(db, { workspace_id: 'workspace_image_test' });
    await withToken(async () => {
      const fake = fakeReplicate({ pollScript: ['failed'] });
      await submitImageGenerationJob(db, job.job_id, { fetchImpl: fake.fetchImpl });
      const failed = await pollImageGenerationJob(db, job.job_id, { fetchImpl: fake.fetchImpl });
      assert.equal(failed.status, 'failed');
      assert.equal(failed.error.code, 'REPLICATE_PREDICTION_FAILED');
      assert.match(failed.error.message, /content flagged/);
    });
  } finally { db.close(); }
});

test('a workspace without a cover simply has none — the book is never blocked by the image engine', () => {
  const db = fixtureDb();
  try {
    assert.equal(getWorkspaceCover(db, 'workspace_image_test'), null);
    const overview = imageEngineOverview(db);
    assert.equal(overview.total_jobs, 0);
    assert.equal(overview.provider, 'replicate');
  } finally { db.close(); }
});

test('the cost cap refuses a job whose estimate exceeds it, before any provider spend', () => {
  const db = fixtureDb();
  try {
    assert.throws(
      () => createImageGenerationJob(db, { workspace_id: 'workspace_image_test', max_cost_usd: 0.001 }),
      error => error.code === 'IMAGE_COST_CAP_EXCEEDED'
    );
    const rows = db.prepare('SELECT COUNT(*) AS n FROM story_image_jobs').get();
    assert.equal(rows.n, 0);
  } finally { db.close(); }
});

test('two connections attempt the same job but only the atomic reservation owner submits', async () => {
  const dbPath = join(mkdtempSync(join(tmpdir(), 'l99-image-reservation-')), 'storage.sqlite');
  const a = new DatabaseSync(dbPath);
  const b = new DatabaseSync(dbPath);
  try {
    a.exec(schema);
    a.prepare('INSERT INTO stories (workspace_id,title) VALUES (?,?)').run('workspace_image_test','A fixture book');
    const job = createImageGenerationJob(a,{workspace_id:'workspace_image_test'});
    await withToken(async () => {
      let resolveProvider;
      let creates=0;
      const fetchImpl=(_url,options)=>{
        assert.equal(options.method,'POST');
        creates++;
        return new Promise(resolve=>{resolveProvider=resolve;});
      };
      const first=submitImageGenerationJob(a,job.job_id,{fetchImpl});
      const second=await submitImageGenerationJob(b,job.job_id,{fetchImpl});
      assert.equal(second.status,'submitting');
      assert.equal(second.attempt_count,1);
      assert.equal(creates,1);
      resolveProvider({ok:true,json:async()=>({id:'pred_atomic'})});
      assert.equal((await first).provider_prediction_id,'pred_atomic');
      assert.equal(getImageGenerationJob(b,job.job_id).status,'processing');
    });
  } finally { b.close();a.close(); }
});

test('an uncertain create stays in reconciliation across repeat submits and does not expose provider errors', async () => {
  const db = fixtureDb();
  try {
    const job = createImageGenerationJob(db,{workspace_id:'workspace_image_test'});
    let calls=0;
    const deps={fetchImpl:async()=>{calls++;throw new Error('internal connection details');}};
    await withToken(async()=>{
      for(let i=0;i<3;i++){
        const result=await submitImageGenerationJob(db,job.job_id,deps);
        assert.equal(result.status,'submission_reconciliation_required');
        assert.equal(result.provider_prediction_id,null);
        assert.equal(result.attempt_count,1);
        assert.equal(result.error.code,'REPLICATE_RECONCILIATION_REQUIRED');
        assert.doesNotMatch(result.error.message,/internal connection/);
      }
    });
    assert.equal(calls,1);
    assert.equal(imageEngineOverview(db).reconciliation_required_count,1);
  } finally { db.close(); }
});

test('old unclaimed rows and stale claims require reconciliation instead of automatic repost', async () => {
  const db = fixtureDb();
  try {
    const old = createImageGenerationJob(db,{workspace_id:'workspace_image_test',prompt:'Old job'});
    const stale = createImageGenerationJob(db,{workspace_id:'workspace_image_test',prompt:'Stale claim'});
    db.prepare('UPDATE story_image_jobs SET submission_contract=0 WHERE job_id=?').run(old.job_id);
    db.prepare("UPDATE story_image_jobs SET status='submitting',updated_at=?,attempt_count=1 WHERE job_id=?").run(Date.now()-180_000,stale.job_id);
    await withToken(async()=>{
      for(const job of [old,stale]){
        const result=await submitImageGenerationJob(db,job.job_id,{fetchImpl:()=>assert.fail('no provider POST')});
        assert.equal(result.status,'submission_reconciliation_required');
      }
    });
  } finally { db.close(); }
});

test('the server-owned catalog rejects unpriced models and malformed caps before creating a job', () => {
  const db=fixtureDb();
  try {
    const input={workspace_id:'workspace_image_test'};
    for(const provider_model of ['not/approved','constructor','__proto__']){
      assert.throws(()=>createImageGenerationJob(db,{...input,provider_model}),{code:'IMAGE_MODEL_UNSUPPORTED'});
    }
    for(const max_cost_usd of ['not a number',Infinity,-1]){
      assert.throws(()=>createImageGenerationJob(db,{...input,max_cost_usd}),{code:'IMAGE_COST_CAP_INVALID'});
    }
    assert.equal(imageEngineOverview(db).total_jobs,0);
  } finally { db.close(); }
});

test('actual billed cost stays unknown even for historical rows that copied the estimate', async () => {
  const db=fixtureDb();
  try {
    const job=createImageGenerationJob(db,{workspace_id:'workspace_image_test'});
    await withToken(async()=>{
      const fake=fakeReplicate();
      await submitImageGenerationJob(db,job.job_id,{fetchImpl:fake.fetchImpl});
      const done=await pollImageGenerationJob(db,job.job_id,{fetchImpl:fake.fetchImpl});
      assert.equal(done.status,'succeeded');
      assert.equal(done.actual_cost_usd,null);
      assert.equal(done.receipt.cost_basis,'model_rate_estimate');
      assert.equal(done.receipt.estimated_cost_usd,0.003);
    });
    db.prepare('UPDATE story_image_jobs SET actual_cost_usd=? WHERE job_id=?').run(0.003,job.job_id);
    assert.equal(getImageGenerationJob(db,job.job_id).actual_cost_usd,null);
    assert.equal(imageEngineOverview(db).total_actual_cost_usd,null);
    assert.equal(imageEngineOverview(db).recent_jobs[0].actual_cost_usd,null);
  } finally { db.close(); }
});

test('provider output outside Replicate delivery boundary is never fetched (SSRF guard)', async () => {
  const db = fixtureDb();
  try {
    await withToken(async () => {
      const job = createImageGenerationJob(db, { workspace_id: 'workspace_image_test', purpose: 'story_image', prompt: 'ssrf guard scene', max_cost_usd: 0.05 });
      let downloads = 0;
      const fetchImpl = async (url, options = {}) => {
        const href = String(url);
        if (href.includes('/v1/models/')) return { ok: true, status: 201, json: async () => ({ id: 'pred_ssrf', status: 'starting' }) };
        if (href.includes('/v1/predictions/')) return { ok: true, status: 200, json: async () => ({ id: 'pred_ssrf', status: 'succeeded', output: ['https://169.254.169.254/latest/meta-data/'] }) };
        downloads += 1;
        throw new Error(`Unexpected fetch: ${href}`);
      };
      await submitImageGenerationJob(db, job.job_id, { fetchImpl });
      const done = await pollImageGenerationJob(db, job.job_id, { fetchImpl });
      assert.equal(downloads, 0);
      assert.equal(done.status, 'copy_failed');
      assert.match(done.error.message, /trusted Replicate delivery boundary/);
    });
  } finally { db.close(); }
});

test('stored image path outside the output directory is never served (traversal guard)', async () => {
  const db = fixtureDb();
  try {
    const job = createImageGenerationJob(db, { workspace_id: 'workspace_image_test', purpose: 'story_image', prompt: 'traversal guard scene', max_cost_usd: 0.05 });
    db.prepare(`UPDATE story_image_jobs SET status='succeeded', storage_path='/etc/passwd' WHERE job_id=?`).run(job.job_id);
    assert.equal(getImageGenerationFile(db, job.job_id), null);
  } finally { db.close(); }
});


test('an untrusted provider API base never receives the bearer token', async () => {
  const db = fixtureDb();
  const prior = process.env.REPLICATE_API_BASE;
  process.env.REPLICATE_API_BASE = 'https://evil.example.com';
  try {
    assert.equal(trustedProviderApiBase(), null);
    assert.equal(trustedProviderApiBase('https://api.replicate.com/'), 'https://api.replicate.com');
    assert.equal(trustedProviderApiBase('http://api.replicate.com'), null);
    await withToken(async () => {
      const job = createImageGenerationJob(db, { workspace_id: 'workspace_image_test', purpose: 'story_image', prompt: 'A lantern door in a storm.' });
      const fake = fakeReplicate();
      const submitted = await submitImageGenerationJob(db, job.job_id, { fetchImpl: fake.fetchImpl });
      assert.equal(submitted.status, 'provider_unconfigured');
      assert.equal(fake.calls.creates, 0);
    });
  } finally {
    if (prior === undefined) delete process.env.REPLICATE_API_BASE; else process.env.REPLICATE_API_BASE = prior;
    db.close();
  }
});

test('oversized prompts are refused before any job row exists', () => {
  const db = fixtureDb();
  try {
    assert.throws(
      () => createImageGenerationJob(db, { workspace_id: 'workspace_image_test', purpose: 'story_image', prompt: 'x'.repeat(4001) }),
      /too long/
    );
  } finally { db.close(); }
});

test('concurrent polls preserve the winning artifact bytes and receipt', async () => {
  const db = fixtureDb();
  try {
    await withToken(async () => {
      const job = createImageGenerationJob(db, { workspace_id: 'workspace_image_test', purpose: 'story_image', prompt: 'Concurrent cover scene.' });
      const fake = fakeReplicate();
      await submitImageGenerationJob(db, job.job_id, { fetchImpl: fake.fetchImpl });
      let releaseDownload;
      let signalDownload;
      const waiting = new Promise(resolve => { signalDownload = resolve; });
      const released = new Promise(resolve => { releaseDownload = resolve; });
      const lateFetch = async (url, options) => {
        if (!String(url).endsWith('/output.png')) return fake.fetchImpl(url, options);
        signalDownload();
        await released;
        const bytes = Uint8Array.from([...PNG_BYTES, 1]).buffer;
        return { ok: true, arrayBuffer: async () => bytes };
      };
      const latePoll = pollImageGenerationJob(db, job.job_id, { fetchImpl: lateFetch });
      await waiting;
      let winner;
      try { winner = await pollImageGenerationJob(db, job.job_id, { fetchImpl: fake.fetchImpl }); }
      finally { releaseDownload(); }
      assert.equal((await latePoll).artifact_id, winner.artifact_id);
      assert.equal(createHash('sha256').update(readFileSync(winner.storage_path)).digest('hex'), winner.content_hash);
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM story_artifacts WHERE kind='generated_image'").get().n, 1);
      assert.equal(readdirSync(storageDir).filter(name => name.startsWith(job.job_id + '.')).length, 1);
    });
  } finally { db.close(); }
});

test('a delayed copy failure cannot downgrade completed evidence', async () => {
  const db = fixtureDb();
  try {
    await withToken(async () => {
      const job = createImageGenerationJob(db, { workspace_id: 'workspace_image_test', purpose: 'story_image', prompt: 'Completed cover scene.' });
      const fake = fakeReplicate();
      await submitImageGenerationJob(db, job.job_id, { fetchImpl: fake.fetchImpl });
      let signalDownload;
      let releaseDownload;
      const waiting = new Promise(resolve => { signalDownload = resolve; });
      const released = new Promise(resolve => { releaseDownload = resolve; });
      const latePoll = pollImageGenerationJob(db, job.job_id, { fetchImpl: async (url, options) => {
        if (!String(url).endsWith('/output.png')) return fake.fetchImpl(url, options);
        signalDownload();
        await released;
        return { ok: false, status: 500 };
      } });
      await waiting;
      let winner;
      try { winner = await pollImageGenerationJob(db, job.job_id, { fetchImpl: fake.fetchImpl }); }
      finally { releaseDownload(); }
      assert.equal((await latePoll).status, 'succeeded');
      assert.equal(getImageGenerationJob(db, job.job_id).artifact_id, winner.artifact_id);
    });
  } finally { db.close(); }
});

test('image routes preserve job and billing evidence by not exposing deletion or prune', async () => {
  const { default: routes } = await import('../routes/imageEngine.js');
  const registered = [];
  const router = Object.fromEntries(['get', 'post', 'delete'].map(method =>
    [method, (path) => { registered.push([method, path]); }]));
  const db = fixtureDb();
  try {
    routes(router, db);
    assert.ok(registered.some(([method, path]) => method === 'get' && path === '/api/image-engine/jobs/:job_id'));
    assert.equal(registered.some(([method, path]) => method === 'delete' || path.endsWith('/prune')), false);
  } finally {
    db.close();
  }
});
