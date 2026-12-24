// test/bookOs.test.js
// Book OS guard: the seven capabilities exist, render, validate, dedupe,
// and never leak prompt text through the catalog. This is the recurrence
// guard for "prompts ordered but never landed in-repo" (2026-12-19 order,
// found unimplemented 2026-12-24): if a capability disappears or the
// catalog starts exposing prompt bodies, this suite goes red.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BOOK_OS_CAPABILITIES,
  bookOsCatalog,
  renderBookOsPrompt,
  validateBookOsOutput,
  BookOsInputError
} from '../lib/bookOsPrompts.js';
import { runBookOsCapability, BookOsOutputError } from '../lib/bookOsService.js';

const EXPECTED = [
  'book-idea-generator',
  'viral-book-outline-creator',
  'full-chapter-writer',
  'authority-builder',
  'book-title-cover-genius',
  'editor-proofreader',
  'instant-publishing-strategy-kdp'
];

const SAMPLE_INPUTS = {
  'book-idea-generator': { seed: 'a nurse who writes at night', count: 3 },
  'viral-book-outline-creator': { title: 'Night Shift', premise: 'A nurse writes a novel between rounds.' },
  'full-chapter-writer': { title: 'Night Shift', chapter_number: 20, chapter_job: 'The secret breaks open.' },
  'authority-builder': { passage: 'I think maybe this matters.' },
  'book-title-cover-genius': { premise: 'Urban romance: loyalty tested by money.', genre: 'urban romance', count: 10 },
  'editor-proofreader': { text: 'She dont know nothing about it.' },
  'instant-publishing-strategy-kdp': { title: 'Night Shift', premise: 'A nurse writes a novel between rounds.' }
};

test('all seven Book OS capabilities exist in pipeline order', () => {
  assert.deepEqual(BOOK_OS_CAPABILITIES.map(c => c.id), EXPECTED);
  assert.deepEqual(BOOK_OS_CAPABILITIES.map(c => c.stage), [1, 2, 3, 4, 5, 6, 7]);
  for (const cap of BOOK_OS_CAPABILITIES) {
    assert.match(cap.prompt_hash, /^[0-9a-f]{64}$/);
    assert.ok(cap.required_inputs.length > 0, cap.id);
    assert.ok(cap.output_fields.length > 0, cap.id);
  }
});

test('catalog exposes metadata only, never prompt text', () => {
  const catalog = bookOsCatalog();
  const serialized = JSON.stringify(catalog);
  for (const cap of BOOK_OS_CAPABILITIES) {
    assert.ok(!serialized.includes(cap.system.slice(0, 60)), `${cap.id} system leaked`);
    assert.ok(!serialized.includes(cap.task.slice(0, 60)), `${cap.id} task leaked`);
  }
  assert.equal(catalog.capabilities.length, 7);
});

test('every capability renders with sample inputs and no unfilled slots', () => {
  for (const id of EXPECTED) {
    const rendered = renderBookOsPrompt(id, SAMPLE_INPUTS[id]);
    assert.equal(rendered.capability_id, id);
    assert.ok(!rendered.prompt.includes('{{'), `${id} left a slot unfilled`);
    assert.ok(rendered.system.length > 100);
  }
});

test('missing and unknown inputs are rejected by name', () => {
  assert.throws(
    () => renderBookOsPrompt('book-idea-generator', {}),
    err => err instanceof BookOsInputError && err.missing.includes('seed')
  );
  assert.throws(
    () => renderBookOsPrompt('book-idea-generator', { seed: 'x', bogus: 1 }),
    /unknown inputs/
  );
  assert.throws(() => renderBookOsPrompt('nope', {}), /unknown Book OS capability/);
});

test('output contract validation names missing fields', () => {
  assert.deepEqual(validateBookOsOutput('book-title-cover-genius', { titles: [] }),
    { ok: false, missing_fields: ['cover_concept'] });
  assert.equal(validateBookOsOutput('book-title-cover-genius',
    { titles: [{}], cover_concept: {} }).ok, true);
});

test('run returns a receipt and dedupes identical retries', async () => {
  let calls = 0;
  const store = new Map();
  const completeJson = async () => { calls += 1; return { ideas: [{ rank: 1 }] }; };
  const args = {
    capabilityId: 'book-idea-generator',
    input: SAMPLE_INPUTS['book-idea-generator'],
    idempotencyKey: 'test-key',
    completeJson,
    store
  };
  const first = await runBookOsCapability(args);
  const second = await runBookOsCapability(args);
  assert.equal(calls, 1, 'retry must not re-call the model (no duplicate billing)');
  assert.equal(first.deduplicated, false);
  assert.equal(second.deduplicated, true);
  assert.equal(first.run_id, second.run_id);
  assert.match(first.prompt_hash, /^[0-9a-f]{64}$/);
  assert.ok(!JSON.stringify(first).includes('You are the StoryEngine'), 'receipt leaked prompt text');
});

test('run fails closed on contract-violating model output', async () => {
  await assert.rejects(
    runBookOsCapability({
      capabilityId: 'editor-proofreader',
      input: SAMPLE_INPUTS['editor-proofreader'],
      completeJson: async () => ({ wrong: true }),
      store: new Map()
    }),
    err => err instanceof BookOsOutputError && err.missing_fields.includes('edit')
  );
});
