// lib/bookOsService.js
// Runs one Book OS capability through the injected model boundary.
// Idempotency: same capability + same inputs + same idempotency key returns
// a stored receipt or an unresolved pending state. Scoped production calls
// atomically claim before model execution; ambiguous outcomes are not retried.
// Receipts carry prompt id/version/hash, never prompt text.

import { createHash, randomUUID } from 'node:crypto';
import { renderBookOsPrompt, validateBookOsOutput, BookOsInputError } from './bookOsPrompts.js';

export class BookOsOutputError extends Error {
  constructor(message, missingFields = []) {
    super(message);
    this.name = 'BookOsOutputError';
    this.code = 'BOOK_OS_OUTPUT';
    this.missing_fields = missingFields;
  }
}

export class BookOsPendingError extends Error {
  constructor() {
    super('Book OS run is pending or requires review');
    this.name = 'BookOsPendingError';
    this.code = 'BOOK_OS_PENDING';
  }
}

function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  return `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}

export function bookOsIdempotencyKey(capabilityId, input, clientKey) {
  return createHash('sha256')
    .update(`${capabilityId}\n${stableStringify(input || {})}\n${clientKey || ''}`)
    .digest('hex');
}

// store: Map-like { get(key), set(key, value) } for receipts. The route
// wires a durable store; tests wire a Map. completeJson(prompt, options)
// is the llmClient boundary, injected so this module stays testable.
export async function runBookOsCapability({ capabilityId, input = {}, idempotencyKey, completeJson, store, scope } = {}) {
  if (typeof completeJson !== 'function') {
    throw new BookOsInputError('completeJson model boundary is required');
  }
  const rendered = renderBookOsPrompt(capabilityId, input);
  const scoped = scope !== undefined;
  if (scoped && (!Array.isArray(scope) || scope.length !== 2
      || scope.some(value => typeof value !== 'string' || !value.trim())
      || !store || typeof store.get !== 'function' || typeof store.claim !== 'function' || typeof store.finish !== 'function')) {
    throw new BookOsInputError('verified tenant/workspace and atomic receipt store are required');
  }
  const legacyKey = bookOsIdempotencyKey(capabilityId, input, idempotencyKey);
  const key = scoped
    ? createHash('sha256').update(stableStringify(['book-os-tenant-workspace-v1', ...scope, legacyKey])).digest('hex')
    : legacyKey;
  if (store && typeof store.get === 'function') {
    const prior = await store.get(key);
    if (prior?.status === 'pending') throw new BookOsPendingError();
    if (prior) return { ...prior, deduplicated: true };
    // Historical records lack a tenant-bound receipt key. Preserve them without
    // returning potentially mis-scoped private content or replaying a paid call.
    if (scoped && await store.get(legacyKey)) throw new BookOsPendingError();
  }
  if (scoped && !(await store.claim(key, capabilityId))) throw new BookOsPendingError();
  const output = await completeJson(`${rendered.system}\n\n${rendered.prompt}`, {
    task: 'json',
    capability_id: rendered.capability_id,
    // The provider might have processed a request whose outcome was lost.
    // A durable pending receipt blocks replay; disable internal retries too.
    ...(scoped ? { maxRetries: 0 } : {})
  });
  const check = validateBookOsOutput(capabilityId, output);
  if (!check.ok) {
    throw new BookOsOutputError(
      `${capabilityId} output missing fields: ${check.missing_fields.join(', ')}`,
      check.missing_fields
    );
  }
  const receipt = {
    run_id: randomUUID(),
    capability_id: rendered.capability_id,
    prompt_version: rendered.version,
    prompt_hash: rendered.prompt_hash,
    idempotency_key: key,
    deduplicated: false,
    output
  };
  if (scoped) await store.finish(key, receipt);
  else if (store && typeof store.set === 'function') await store.set(key, receipt);
  return receipt;
}
