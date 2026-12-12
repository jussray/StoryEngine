import test from 'node:test';
import assert from 'node:assert/strict';
import {createPublicAccountThrottle} from '../lib/publicAccountThrottle.js';

test('one email cannot exhaust another creator\'s attempts, and casing cannot evade throttling',()=>{
  let now=1000;
  const allow=createPublicAccountThrottle({clock:()=>now});
  for(let attempt=0;attempt<12;attempt++) assert.equal(allow('Creator@Example.test'),true);
  assert.equal(allow('creator@example.test'),false);
  assert.equal(allow(' creator@EXAMPLE.test '),false);
  assert.equal(allow('someone-else@example.test'),true);
  now+=60_000;
  assert.equal(allow('creator@example.test'),true);
  now-=1;
  assert.equal(allow('creator@example.test'),true,'clock rollback resets the window');
});

test('bounded attempt ledger does not globally lock out new creators at capacity',()=>{
  const allow=createPublicAccountThrottle({clock:()=>12345});
  for(let n=0;n<4096;n++) assert.equal(allow('account-'+n+'@example.test'),true);
  assert.equal(allow('overflow@example.test'),true);
  // Oldest slot is evicted: no global lockout and no unbounded map growth.
  for(let n=0;n<12;n++) assert.equal(allow('account-0@example.test'),true);
  assert.equal(allow('account-0@example.test'),false);
  assert.equal(allow('account-1@example.test'),true);
});

test('malformed emails share one bounded anonymous lane',()=>{
  const allow=createPublicAccountThrottle({clock:()=>45678});
  for(let attempt=0;attempt<12;attempt++)assert.equal(allow(null),true);
  assert.equal(allow(undefined),false);
  assert.equal(allow(''),false);
  assert.equal(allow('not-an-address'),false);
  assert.equal(allow('bad address@example.test'),false);
  assert.equal(allow('x'.repeat(254)+'@example.test'),false);
  assert.equal(allow('valid@example.test'),true);
});
