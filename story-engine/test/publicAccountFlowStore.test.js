import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createPublicAccountFlowStore } from '../lib/publicAccountFlowStore.js';

const verifier = 'v'.repeat(43);
function fixture(run) {
  const db = new DatabaseSync(':memory:');
  let now = 1000;
  try { run(createPublicAccountFlowStore(db, { clock: () => now, ttlMs: 100, capacity: 2 }), db, n => { now += n; }); }
  finally { db.close(); }
}

test('callback consumes a browser-bound verifier exactly once', () => fixture((store, db) => {
  const token = store.begin('signup', verifier);
  assert.match(token, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(token, verifier);
  assert.equal(db.prepare('SELECT token_hash FROM public_account_flows').get().token_hash === token, false);
  assert.equal(store.consume('signup', token), verifier);
  assert.equal(store.consume('signup', token), null);
}));

test('wrong browser, wrong flow and malformed tokens cannot consume a transaction', () => fixture(store => {
  const token = store.begin('recovery', verifier);
  assert.equal(store.consume('recovery', 'x'.repeat(43)), null);
  assert.equal(store.consume('signup', token), null);
  assert.equal(store.consume('recovery', 'invalid'), null);
  assert.equal(store.consume('recovery', token), verifier);
}));

test('expired transactions fail closed and capacity is bounded', () => fixture((store, db, advance) => {
  const token = store.begin('signup', verifier);
  store.begin('recovery', verifier);
  assert.throws(() => store.begin('signup', verifier), /capacity/);
  advance(100);
  assert.equal(store.consume('signup', token), null);
  assert.match(store.begin('signup', verifier), /^[A-Za-z0-9_-]{43}$/);
  assert.equal(db.prepare('SELECT count(*) AS n FROM public_account_flows').get().n, 1);
}));

test('invalid flow or PKCE verifier is rejected without a stored transaction', () => fixture((store, db) => {
  assert.throws(() => store.begin('login', verifier), /invalid/);
  assert.throws(() => store.begin('signup', 'short'), /invalid/);
  assert.equal(db.prepare('SELECT count(*) AS n FROM public_account_flows').get().n, 0);
}));
