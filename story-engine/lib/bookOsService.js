// lib/bookOsService.js
// Runs one Book OS capability through the injected model boundary.
// Idempotency: same capability + same inputs + same idempotency key returns
// the stored receipt instead of a second model call, so a retry can never
// double-bill. Receipts carry prompt id/version/hash, never prompt text.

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
export async function runBookOsCapability({ capabilityId, input = {}, idempotencyKey, completeJson, store } = {}) {
  if (typeof completeJson !== 'function') {
    throw new BookOsInputError('completeJson model boundary is required');
  }
  const rendered = renderBookOsPrompt(capabilityId, input);
  const key = bookOsIdempotencyKey(capabilityId, input, idempotencyKey);
  if (store && typeof store.get === 'function') {
    const prior = await store.get(key);
    if (prior) return { ...prior, deduplicated: true };
  }
  const output = await completeJson(`${rendered.system}\n\n${rendered.prompt}`, {
    task: 'json',
    capability_id: rendered.capability_id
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
  if (store && typeof store.set === 'function') await store.set(key, receipt);
  return receipt;
}
