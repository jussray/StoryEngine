import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

import {
  PRODUCT_BUILD_DIRECTIVE_CONTRACT,
  PRODUCT_BUILD_RECEIPT_CONTRACT,
  ProductBuildDirectiveValidationError,
  ProductBuildReceiptReadbackError,
  ProductBuildIdempotencyConflictError,
  createProductBuildReceipt,
  executeProductBuildDirective,
  productBuildIdempotencyKeyHash,
  readProductBuildReceipt,
  isFounderControlRoomProductController,
  productBuildDirectiveHash,
  productBuildReceiptHash,
  validateProductBuildDirective,
} from '../lib/productBuildControl.js';

const expectedHeadSha = 'b'.repeat(40);
const CROSS_REPO_FOUNDER_DECISION_HASH = '45a2b662e3d015dcf8482304198b1df804766ed583627992b9d1be2ee76d394d';

function validDirective() {
  const value = {
    contract: PRODUCT_BUILD_DIRECTIVE_CONTRACT,
    directiveId: 'chief-capability-plan:' + 'c'.repeat(64),
    idempotencyKey: 'chief-capability-plan:' + 'c'.repeat(64),
    proposal: {
      proposalId: 'chief-storyengine-build-001',
      proposalHash: 'a'.repeat(64),
      projectSlug: 'l99',
      actionType: 'build-product-control-room-loop',
      expectedHeadSha,
      capabilityPlanHash: 'c'.repeat(64),
    },
    founderDecisionHash: CROSS_REPO_FOUNDER_DECISION_HASH,
    productControlRoomId: 'storyengine-control-room',
    repository: 'jussray/StoryEngine',
    objective: 'Prove one bounded FCR to StoryEngine Control Room execution and receipt loop.',
    allowedCapabilities: ['founder-control-room-federation'],
    allowedMutationScope: ['control-room:event-log'],
    authorityCeiling: 'reversible_product_change',
    requiredProof: ['node-test', 'playwright'],
    stopConditions: ['any-authority-drift', 'one-successful-receipt'],
    rollback: 'Delete the single product-build audit event and revert the focused product-control-room adapter commit.',
    chiefCapabilityPlanRequired: true,
    executionAuthorized: true,
    receiptRequired: true,
    mergeAuthorized: false,
    deployAuthorized: false,
    providerMutationAuthorized: false,
  };
  return { ...value, directiveHash: productBuildDirectiveHash(value) };
}

function createEventDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id TEXT NOT NULL,
      mode TEXT,
      event_type TEXT NOT NULL,
      payload TEXT,
      duration_ms INTEGER,
      rollback INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );
  `);
  return db;
}

test('StoryEngine accepts the exact bounded FCR product build directive', () => {
  const directive = validDirective();
  assert.deepEqual(validateProductBuildDirective(directive, { expectedHeadSha }), []);
  assert.equal(directive.founderDecisionHash, CROSS_REPO_FOUNDER_DECISION_HASH);
  assert.match(directive.directiveHash, /^[0-9a-f]{64}$/);
});

test('dedicated product controller identity is exact and cannot be widened by admin role alone', () => {
  assert.equal(isFounderControlRoomProductController({
    type: 'scoped_api_key',
    role: 'administrator',
    tenant_id: 'founder-control-room',
    actor_id: 'fcr-storyengine-control-room',
  }), true);
  assert.equal(isFounderControlRoomProductController({
    type: 'scoped_api_key',
    role: 'administrator',
    tenant_id: 'other-internal-service',
    actor_id: 'fcr-storyengine-control-room',
  }), false);
  assert.equal(isFounderControlRoomProductController({
    type: 'scoped_api_key',
    role: 'administrator',
    tenant_id: 'founder-control-room',
    actor_id: 'other-fcr-admin',
  }), false);
  assert.equal(isFounderControlRoomProductController({
    type: 'session',
    role: 'administrator',
    tenant_id: 'founder-control-room',
    actor_id: 'fcr-storyengine-control-room',
  }), false);
});

test('StoryEngine rejects wrong repo, stale head, and widened mutation scope', () => {
  const directive = validDirective();

  assert.ok(validateProductBuildDirective({ ...directive, repository: 'jussray/Sekret-Bip' }, { expectedHeadSha })
    .includes('product build directive repository mismatch'));
  assert.ok(validateProductBuildDirective(directive, { expectedHeadSha: 'e'.repeat(40) })
    .includes('product build directive expectedHeadSha does not match this exact runtime head'));

  const widened = { ...directive, allowedMutationScope: ['control-room:event-log', 'repository:write'] };
  widened.directiveHash = productBuildDirectiveHash(widened);
  assert.ok(validateProductBuildDirective(widened, { expectedHeadSha })
    .includes('first product build actuator is limited to the Control Room event log'));
});

test('product receipt remains exact-directive-bound and non-authorizing for merge/deploy/provider mutation', () => {
  const directive = validDirective();
  const receipt = createProductBuildReceipt(directive, { id: 42 });
  assert.equal(receipt.contract, PRODUCT_BUILD_RECEIPT_CONTRACT);
  assert.equal(receipt.idempotencyKeyHash, productBuildIdempotencyKeyHash(directive.idempotencyKey));
  assert.equal(receipt.directiveHash, directive.directiveHash);
  assert.deepEqual(receipt.changedResources, ['control-room:event-log']);
  assert.deepEqual(receipt.proofRefs, ['storyengine:event-log:42']);
  assert.equal(receipt.mergePerformed, false);
  assert.equal(receipt.deployPerformed, false);
  assert.equal(receipt.providerMutationPerformed, false);
  assert.equal(receipt.receiptHash, productBuildReceiptHash({ ...receipt, receiptHash: undefined }));
});

test('replaying the same directive returns the original receipt without a second mutation', () => {
  const db = createEventDb();
  try {
    const directive = validDirective();
    const first = executeProductBuildDirective(db, directive, { expectedHeadSha });
    const replay = executeProductBuildDirective(db, directive, { expectedHeadSha });

    assert.deepEqual(replay, first);
    assert.equal(replay.executionReceiptId, first.executionReceiptId);
    assert.equal(replay.receiptHash, first.receiptHash);

    const row = db.prepare(`
      SELECT COUNT(*) AS count
      FROM events
      WHERE event_type = 'control_room.product_build_directive_executed'
    `).get();
    assert.equal(Number(row.count), 1);
  } finally {
    db.close();
  }
});

test('the explicit idempotency key survives a renewed founder approval without a second event', () => {
  const db = createEventDb();
  try {
    const directive = validDirective();
    const first = executeProductBuildDirective(db, directive, { expectedHeadSha });
    const renewedApproval = { ...directive, founderDecisionHash: 'e'.repeat(64) };
    renewedApproval.directiveHash = productBuildDirectiveHash(renewedApproval);
    assert.equal(renewedApproval.directiveHash, directive.directiveHash);
    const replay = executeProductBuildDirective(db, renewedApproval, { expectedHeadSha });
    assert.deepEqual(replay, first);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM events').get().count), 1);
  } finally {
    db.close();
  }
});

test('reusing an idempotency key for changed parameters is a conflict, not a second mutation', () => {
  const db = createEventDb();
  try {
    const directive = validDirective();
    executeProductBuildDirective(db, directive, { expectedHeadSha });
    const changed = { ...directive, objective: directive.objective + ' changed' };
    changed.directiveHash = productBuildDirectiveHash(changed);
    assert.throws(
      () => executeProductBuildDirective(db, changed, { expectedHeadSha }),
      ProductBuildIdempotencyConflictError,
    );
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM events').get().count), 1);
  } finally {
    db.close();
  }
});

test('read-only receipt lookup reconstructs the exact event receipt without another mutation', () => {
  const db = createEventDb();
  try {
    const directive = validDirective();
    const original = executeProductBuildDirective(db, directive, { expectedHeadSha });
    const before = Number(db.prepare('SELECT COUNT(*) AS count FROM events').get().count);

    const readback = readProductBuildReceipt(db, productBuildIdempotencyKeyHash(directive.idempotencyKey), directive.directiveHash);

    const after = Number(db.prepare('SELECT COUNT(*) AS count FROM events').get().count);
    assert.deepEqual(readback.receipt, original);
    assert.equal(readback.eventId, Number(original.executionReceiptId.replace('storyengine-event-', '')));
    assert.ok(Number.isFinite(readback.eventCreatedAt));
    assert.deepEqual(readback.eventIdentity, {
      idempotencyKeyHash: productBuildIdempotencyKeyHash(directive.idempotencyKey),
      founderDecisionHash: directive.founderDecisionHash,
      proposalId: directive.proposal.proposalId,
      capabilityPlanHash: directive.proposal.capabilityPlanHash,
      expectedHeadSha: directive.proposal.expectedHeadSha,
      productControlRoomId: 'storyengine-control-room',
      repository: 'jussray/StoryEngine',
      changedResource: 'control-room:event-log',
    });
    assert.equal(after, before);
  } finally {
    db.close();
  }
});

test('receipt lookup returns null when the provider event has not been observed', () => {
  const db = createEventDb();
  try {
    assert.equal(readProductBuildReceipt(db, 'f'.repeat(64), 'e'.repeat(64)), null);
  } finally {
    db.close();
  }
});

test('receipt lookup fails closed for duplicate or identity-mismatched event records', () => {
  const db = createEventDb();
  try {
    const directive = validDirective();
    executeProductBuildDirective(db, directive, { expectedHeadSha });
    db.prepare(`
      INSERT INTO events (workspace_id, mode, event_type, payload, rollback, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      'control-room',
      'control_room',
      'control_room.product_build_directive_executed',
      JSON.stringify({
        idempotency_key_hash: productBuildIdempotencyKeyHash(directive.idempotencyKey),
        directive_hash: directive.directiveHash,
        founder_decision_hash: directive.founderDecisionHash,
        proposal_id: directive.proposal.proposalId,
        capability_plan_hash: directive.proposal.capabilityPlanHash,
        expected_head_sha: directive.proposal.expectedHeadSha,
        product_control_room_id: 'storyengine-control-room',
        repository: 'jussray/StoryEngine',
        changed_resource: 'control-room:event-log',
      }),
      1,
      Date.now(),
    );
    assert.throws(() => readProductBuildReceipt(db, productBuildIdempotencyKeyHash(directive.idempotencyKey), directive.directiveHash), ProductBuildReceiptReadbackError);
  } finally {
    db.close();
  }

  const mismatchedDb = createEventDb();
  try {
    const directive = validDirective();
    mismatchedDb.prepare(`
      INSERT INTO events (workspace_id, mode, event_type, payload, rollback, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      'control-room',
      'control_room',
      'control_room.product_build_directive_executed',
      JSON.stringify({
        idempotency_key_hash: productBuildIdempotencyKeyHash(directive.idempotencyKey),
        directive_hash: directive.directiveHash,
        founder_decision_hash: directive.founderDecisionHash,
        proposal_id: directive.proposal.proposalId,
        capability_plan_hash: directive.proposal.capabilityPlanHash,
        expected_head_sha: directive.proposal.expectedHeadSha,
        product_control_room_id: 'storyengine-control-room',
        repository: 'jussray/Sekret-Bip',
        changed_resource: 'control-room:event-log',
      }),
      1,
      Date.now(),
    );
    assert.throws(() => readProductBuildReceipt(mismatchedDb, productBuildIdempotencyKeyHash(directive.idempotencyKey), directive.directiveHash), ProductBuildReceiptReadbackError);
  } finally {
    mismatchedDb.close();
  }
});

test('receipt lookup rejects malformed directive hashes', () => {
  const db = createEventDb();
  try {
    assert.throws(
      () => readProductBuildReceipt(db, 'not-a-hash', 'e'.repeat(64)),
      error => error instanceof ProductBuildDirectiveValidationError
        && error.errors.includes('idempotencyKeyHash and directiveHash must be SHA-256 hashes'),
    );
  } finally {
    db.close();
  }
});

test('invalid directives throw a bounded validation error while execution faults remain distinct', () => {
  const db = createEventDb();
  try {
    const invalid = validDirective();
    invalid.repository = 'jussray/not-storyengine';
    invalid.directiveHash = productBuildDirectiveHash(invalid);
    assert.throws(
      () => executeProductBuildDirective(db, invalid, { expectedHeadSha }),
      error => error instanceof ProductBuildDirectiveValidationError
        && error.errors.includes('product build directive repository mismatch'),
    );
  } finally {
    db.close();
  }
});

test('product-build execution fails closed when an outer deferred transaction could weaken the mutation lock', () => {
  const db = createEventDb();
  try {
    db.exec('BEGIN');
    assert.throws(
      () => executeProductBuildDirective(db, validDirective(), { expectedHeadSha }),
      /top-level immediate transaction/,
    );
    db.exec('ROLLBACK');

    const row = db.prepare(`
      SELECT COUNT(*) AS count
      FROM events
      WHERE event_type = 'control_room.product_build_directive_executed'
    `).get();
    assert.equal(Number(row.count), 0);
  } finally {
    if (db.isTransaction) db.exec('ROLLBACK');
    db.close();
  }
});


test('production product-build exact-head binding follows provider-native Railway identity', () => {
  const directive = validDirective();
  const prior = {
    NODE_ENV: process.env.NODE_ENV,
    EXPECTED_HEAD_SHA: process.env.EXPECTED_HEAD_SHA,
    RAILWAY_GIT_COMMIT_SHA: process.env.RAILWAY_GIT_COMMIT_SHA,
    L99_RELEASE_SHA: process.env.L99_RELEASE_SHA,
  };
  try {
    process.env.NODE_ENV = 'production';
    process.env.EXPECTED_HEAD_SHA = 'f'.repeat(40);
    process.env.RAILWAY_GIT_COMMIT_SHA = expectedHeadSha;
    process.env.L99_RELEASE_SHA = 'e'.repeat(40);

    // A stale CI marker cannot override provider-native production identity.
    assert.deepEqual(validateProductBuildDirective(directive), []);

    process.env.RAILWAY_GIT_COMMIT_SHA = 'f'.repeat(40);
    assert.ok(validateProductBuildDirective(directive)
      .includes('product build directive expectedHeadSha does not match this exact runtime head'));

    process.env.RAILWAY_GIT_COMMIT_SHA = 'not-a-sha';
    assert.ok(validateProductBuildDirective(directive)
      .includes('trusted runtime head must be an exact 40-character Git SHA'));
  } finally {
    for (const [key, value] of Object.entries(prior)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('production product-build exact-head binding uses configured fallback only without Railway identity and otherwise fails closed', () => {
  const directive = validDirective();
  const prior = {
    NODE_ENV: process.env.NODE_ENV,
    EXPECTED_HEAD_SHA: process.env.EXPECTED_HEAD_SHA,
    RAILWAY_GIT_COMMIT_SHA: process.env.RAILWAY_GIT_COMMIT_SHA,
    L99_RELEASE_SHA: process.env.L99_RELEASE_SHA,
  };
  try {
    process.env.NODE_ENV = 'production';
    delete process.env.EXPECTED_HEAD_SHA;
    delete process.env.RAILWAY_GIT_COMMIT_SHA;
    process.env.L99_RELEASE_SHA = expectedHeadSha;
    assert.deepEqual(validateProductBuildDirective(directive), []);

    delete process.env.L99_RELEASE_SHA;
    assert.ok(validateProductBuildDirective(directive)
      .includes('product build execution requires trusted runtime exact-head identity'));
  } finally {
    for (const [key, value] of Object.entries(prior)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
