import { createHash } from 'node:crypto';
import { roleAtLeast } from './securityContext.js';
import { log } from '../models/eventModel.js';

export const PRODUCT_BUILD_DIRECTIVE_CONTRACT = 'juss-v10/product-build-directive@v2';
export const PRODUCT_BUILD_RECEIPT_CONTRACT = 'juss-v10/product-build-receipt@v2';
export const STORYENGINE_PRODUCT_CONTROL_ROOM_ID = 'storyengine-control-room';
export const STORYENGINE_PROJECT_ID = 'l99';
export const STORYENGINE_REPOSITORY = 'jussray/StoryEngine';
export const FOUNDER_CONTROL_ROOM_TENANT_ID = 'founder-control-room';
export const FOUNDER_CONTROL_ROOM_ACTOR_ID = 'fcr-storyengine-control-room';

const SHA256 = /^[0-9a-f]{64}$/i;
const FULL_SHA = /^[0-9a-f]{40}$/i;
const FIRST_ACTUATOR_SCOPE = 'control-room:event-log';
const FEDERATION_CAPABILITY = 'founder-control-room-federation';
const PRODUCT_BUILD_EVENT = 'control_room.product_build_directive_executed';

export class ProductBuildDirectiveValidationError extends Error {
  constructor(errors) {
    super(errors.join('; '));
    this.name = 'ProductBuildDirectiveValidationError';
    this.errors = [...errors];
  }
}

export class ProductBuildReceiptReadbackError extends Error {
  constructor() {
    super('Product build receipt readback is ambiguous or inconsistent.');
    this.name = 'ProductBuildReceiptReadbackError';
  }
}

function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizedList(values) {
  if (!Array.isArray(values)) return [];
  return [...new Set(values.map(text).filter(Boolean))].sort();
}

function normalizedProposal(input = {}) {
  return {
    proposalId: text(input.proposalId),
    proposalHash: text(input.proposalHash).toLowerCase(),
    projectSlug: text(input.projectSlug),
    actionType: text(input.actionType),
    expectedHeadSha: text(input.expectedHeadSha).toLowerCase() || null,
    capabilityPlanHash: text(input.capabilityPlanHash).toLowerCase() || null,
  };
}

function digest(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export function productBuildIdempotencyKeyHash(idempotencyKey) {
  return createHash('sha256').update(text(idempotencyKey)).digest('hex');
}

function normalizedDirective(input = {}) {
  return {
    contract: input.contract,
    directiveId: text(input.directiveId),
    idempotencyKey: text(input.idempotencyKey),
    proposal: normalizedProposal(input.proposal),
    founderDecisionHash: text(input.founderDecisionHash).toLowerCase(),
    productControlRoomId: text(input.productControlRoomId),
    repository: text(input.repository),
    objective: text(input.objective),
    allowedCapabilities: normalizedList(input.allowedCapabilities),
    allowedMutationScope: normalizedList(input.allowedMutationScope),
    authorityCeiling: input.authorityCeiling,
    requiredProof: normalizedList(input.requiredProof),
    stopConditions: normalizedList(input.stopConditions),
    rollback: text(input.rollback),
    chiefCapabilityPlanRequired: input.chiefCapabilityPlanRequired,
    executionAuthorized: input.executionAuthorized,
    receiptRequired: input.receiptRequired,
    mergeAuthorized: input.mergeAuthorized,
    deployAuthorized: input.deployAuthorized,
    providerMutationAuthorized: input.providerMutationAuthorized,
  };
}

function trustedRuntimeHead(options = {}) {
  const explicit = text(options.expectedHeadSha).toLowerCase();
  if (explicit) return explicit;

  const production = process.env.NODE_ENV === 'production';
  return text(
    production
      ? (process.env.RAILWAY_GIT_COMMIT_SHA || process.env.L99_RELEASE_SHA)
      : (process.env.EXPECTED_HEAD_SHA || process.env.RAILWAY_GIT_COMMIT_SHA || process.env.L99_RELEASE_SHA)
  ).toLowerCase();
}

export function isFounderControlRoomProductController(identity) {
  return identity?.type === 'scoped_api_key'
    && roleAtLeast(identity, 'administrator')
    && identity?.tenant_id === FOUNDER_CONTROL_ROOM_TENANT_ID
    && identity?.actor_id === FOUNDER_CONTROL_ROOM_ACTOR_ID;
}

export function productBuildDirectiveHash(input) {
  const value = normalizedDirective(input);
  return digest([
    PRODUCT_BUILD_DIRECTIVE_CONTRACT,
    value.directiveId,
    value.idempotencyKey,
    value.proposal,
    value.productControlRoomId,
    value.repository,
    value.objective,
    value.allowedCapabilities,
    value.allowedMutationScope,
    value.authorityCeiling,
    value.requiredProof,
    value.stopConditions,
    value.rollback,
    true,
    true,
    true,
    false,
    false,
    false,
  ]);
}

export function validateProductBuildDirective(input, options = {}) {
  const value = normalizedDirective(input);
  const errors = [];
  const expectedHeadSha = trustedRuntimeHead(options);

  if (value.contract !== PRODUCT_BUILD_DIRECTIVE_CONTRACT) errors.push('product build directive contract is unsupported');
  if (!value.directiveId) errors.push('directiveId is required');
  if (!/^[A-Za-z0-9:._-]{1,128}$/.test(value.idempotencyKey)) errors.push('idempotencyKey is required and must be a stable bounded identifier');
  if (value.directiveId !== value.idempotencyKey) errors.push('directiveId must equal the explicit idempotencyKey');
  if (!SHA256.test(value.proposal.proposalHash)) errors.push('proposalHash must be a SHA-256 hash');
  if (value.proposal.projectSlug !== STORYENGINE_PROJECT_ID) errors.push('product build directive project does not target StoryEngine');
  if (!FULL_SHA.test(value.proposal.expectedHeadSha || '')) errors.push('product build directive requires an exact expectedHeadSha');
  if (expectedHeadSha && !FULL_SHA.test(expectedHeadSha)) errors.push('trusted runtime head must be an exact 40-character Git SHA');
  if (!expectedHeadSha && process.env.NODE_ENV === 'production') errors.push('product build execution requires trusted runtime exact-head identity');
  if (expectedHeadSha && value.proposal.expectedHeadSha !== expectedHeadSha) errors.push('product build directive expectedHeadSha does not match this exact runtime head');
  if (!SHA256.test(value.proposal.capabilityPlanHash || '')) errors.push('product build directive requires a Chief capabilityPlanHash');
  if (!SHA256.test(value.founderDecisionHash)) errors.push('product build directive requires an exact founderDecisionHash');
  if (value.productControlRoomId !== STORYENGINE_PRODUCT_CONTROL_ROOM_ID) errors.push('product build directive control room identity mismatch');
  if (value.repository !== STORYENGINE_REPOSITORY) errors.push('product build directive repository mismatch');
  if (!value.objective) errors.push('product build directive objective is required');
  if (!value.allowedCapabilities.includes(FEDERATION_CAPABILITY)) errors.push('product build directive lacks the StoryEngine federation capability');
  if (value.allowedMutationScope.length !== 1 || value.allowedMutationScope[0] !== FIRST_ACTUATOR_SCOPE) {
    errors.push('first product build actuator is limited to the Control Room event log');
  }
  if (value.authorityCeiling !== 'reversible_product_change') errors.push('product build directive authority ceiling is unsupported');
  if (!value.requiredProof.includes('node-test') || !value.requiredProof.includes('playwright')) {
    errors.push('product build directive must require node-test and playwright proof');
  }
  if (value.stopConditions.length === 0) errors.push('product build directive stop conditions are required');
  if (!value.rollback) errors.push('product build directive rollback is required');
  if (value.chiefCapabilityPlanRequired !== true) errors.push('Chief capability plan must remain required');
  if (value.executionAuthorized !== true || value.receiptRequired !== true) errors.push('product build directive must carry explicit execution and receipt requirements');
  if (value.mergeAuthorized !== false || value.deployAuthorized !== false || value.providerMutationAuthorized !== false) {
    errors.push('product build directive cannot widen merge, deploy, or provider mutation authority');
  }
  if (!SHA256.test(text(input?.directiveHash)) || text(input.directiveHash).toLowerCase() !== productBuildDirectiveHash(value)) {
    errors.push('product build directive hash does not match the canonical directive identity');
  }

  return [...new Set(errors)];
}

function receiptIdentity(receipt) {
  return [
    PRODUCT_BUILD_RECEIPT_CONTRACT,
    receipt.directiveHash,
    receipt.idempotencyKeyHash,
    receipt.productControlRoomId,
    receipt.repository,
    receipt.status,
    normalizedList(receipt.changedResources),
    normalizedList(receipt.proofRefs),
    receipt.executionReceiptId,
    false,
    false,
    false,
  ];
}

export function productBuildReceiptHash(receipt) {
  return digest(receiptIdentity(receipt));
}

export function createProductBuildReceipt(directive, eventRecord) {
  const withoutHash = {
    contract: PRODUCT_BUILD_RECEIPT_CONTRACT,
    directiveHash: text(directive.directiveHash).toLowerCase(),
    idempotencyKeyHash: text(directive.idempotencyKeyHash).toLowerCase() || productBuildIdempotencyKeyHash(directive.idempotencyKey),
    productControlRoomId: STORYENGINE_PRODUCT_CONTROL_ROOM_ID,
    repository: STORYENGINE_REPOSITORY,
    status: 'completed',
    changedResources: [FIRST_ACTUATOR_SCOPE],
    proofRefs: [`storyengine:event-log:${eventRecord.id}`],
    executionReceiptId: `storyengine-event-${eventRecord.id}`,
    mergePerformed: false,
    deployPerformed: false,
    providerMutationPerformed: false,
  };
  return { ...withoutHash, receiptHash: productBuildReceiptHash(withoutHash) };
}

function findExecutedDirectiveEvent(db, idempotencyKeyHash) {
  const matches = db.prepare(`
    SELECT id, created_at, payload, mode, rollback
    FROM events
    WHERE workspace_id = ?
      AND event_type = ?
      AND json_extract(payload, '$.idempotency_key_hash') = ?
    ORDER BY id ASC
    LIMIT 2
  `).all('control-room', PRODUCT_BUILD_EVENT, idempotencyKeyHash);

  if (matches.length > 1) throw new ProductBuildReceiptReadbackError();
  return matches[0] || null;
}

export class ProductBuildIdempotencyConflictError extends Error {
  constructor() {
    super('The idempotency key is already bound to a different product-build directive.');
    this.name = 'ProductBuildIdempotencyConflictError';
  }
}

export function readProductBuildReceipt(db, idempotencyKeyHash, directiveHash) {
  const normalizedKeyHash = text(idempotencyKeyHash).toLowerCase();
  const normalizedDirectiveHash = text(directiveHash).toLowerCase();
  if (!SHA256.test(normalizedKeyHash) || !SHA256.test(normalizedDirectiveHash)) {
    throw new ProductBuildDirectiveValidationError(['idempotencyKeyHash and directiveHash must be SHA-256 hashes']);
  }

  const event = findExecutedDirectiveEvent(db, normalizedKeyHash);
  if (!event) return null;

  let payload;
  try {
    payload = JSON.parse(event.payload || '{}');
  } catch {
    throw new ProductBuildReceiptReadbackError();
  }
  if (payload.idempotency_key_hash !== normalizedKeyHash || payload.directive_hash !== normalizedDirectiveHash) {
    throw new ProductBuildIdempotencyConflictError();
  }

  const eventIdentity = {
    idempotencyKeyHash: text(payload.idempotency_key_hash).toLowerCase(),
    founderDecisionHash: text(payload.founder_decision_hash).toLowerCase(),
    proposalId: text(payload.proposal_id),
    capabilityPlanHash: text(payload.capability_plan_hash).toLowerCase(),
    expectedHeadSha: text(payload.expected_head_sha).toLowerCase(),
    productControlRoomId: text(payload.product_control_room_id),
    repository: text(payload.repository),
    changedResource: text(payload.changed_resource),
  };
  const identityValid = eventIdentity.idempotencyKeyHash === normalizedKeyHash
    && SHA256.test(eventIdentity.founderDecisionHash)
    && eventIdentity.proposalId.length > 0
    && SHA256.test(eventIdentity.capabilityPlanHash)
    && FULL_SHA.test(eventIdentity.expectedHeadSha)
    && eventIdentity.productControlRoomId === STORYENGINE_PRODUCT_CONTROL_ROOM_ID
    && eventIdentity.repository === STORYENGINE_REPOSITORY
    && eventIdentity.changedResource === FIRST_ACTUATOR_SCOPE
    && event.mode === 'control_room'
    && Number(event.rollback) === 1;
  const eventId = Number(event.id);
  const eventCreatedAt = Number(event.created_at);

  if (!identityValid || !Number.isSafeInteger(eventId) || eventId <= 0
    || !Number.isSafeInteger(eventCreatedAt) || eventCreatedAt <= 0) {
    throw new ProductBuildReceiptReadbackError();
  }

  return {
    receipt: createProductBuildReceipt({ directiveHash: normalizedDirectiveHash, idempotencyKeyHash: normalizedKeyHash }, event),
    eventId,
    eventCreatedAt,
    eventIdentity,
  };
}

function withProductBuildMutationLock(db, work) {
  if (db.isTransaction) {
    throw new Error('product build execution requires a top-level immediate transaction');
  }

  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* best-effort rollback */ }
    throw error;
  }
}

export function executeProductBuildDirective(db, directive, options = {}) {
  const errors = validateProductBuildDirective(directive, options);
  if (errors.length > 0) throw new ProductBuildDirectiveValidationError(errors);

  const directiveHash = text(directive.directiveHash).toLowerCase();
  const idempotencyKeyHash = productBuildIdempotencyKeyHash(directive.idempotencyKey);
  const event = withProductBuildMutationLock(db, () => {
    const existing = findExecutedDirectiveEvent(db, idempotencyKeyHash);
    if (existing) {
      let existingPayload;
      try { existingPayload = JSON.parse(existing.payload || '{}'); } catch { throw new ProductBuildReceiptReadbackError(); }
      if (existingPayload.directive_hash !== directiveHash || existingPayload.idempotency_key_hash !== idempotencyKeyHash) {
        throw new ProductBuildIdempotencyConflictError();
      }
      return existing;
    }

    return log(db, {
      workspace_id: 'control-room',
      mode: 'control_room',
      event_type: PRODUCT_BUILD_EVENT,
      payload: {
        idempotency_key_hash: idempotencyKeyHash,
        directive_hash: directiveHash,
        founder_decision_hash: directive.founderDecisionHash,
        proposal_id: directive.proposal.proposalId,
        capability_plan_hash: directive.proposal.capabilityPlanHash,
        expected_head_sha: directive.proposal.expectedHeadSha,
        product_control_room_id: STORYENGINE_PRODUCT_CONTROL_ROOM_ID,
        repository: STORYENGINE_REPOSITORY,
        changed_resource: FIRST_ACTUATOR_SCOPE,
      },
      rollback: true,
    });
  });

  return createProductBuildReceipt(directive, event);
}
