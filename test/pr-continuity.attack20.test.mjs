import test from 'node:test';
import assert from 'node:assert/strict';
import {
  START_MARKER,
  END_MARKER,
  SCHEMA,
  isCurrentCompareStatus,
  classifyCompareStatus,
  classifyUpdateBranchRejection,
  resolveLiveBaseComparison,
  assertExpectedHead,
  replaceManagedBlock,
  continuityBlock,
  collectRolloverOrder,
  detectorState,
  sameRepositoryPull,
} from '../scripts/pr-continuity.mjs';

const repo = 'jussray/example';
const baseRepo = { full_name: repo };
function pr(number, baseRef, headRef, state = 'open', headRepo = baseRepo) {
  return { number, state, base: { ref: baseRef, repo: baseRepo }, head: { ref: headRef, repo: headRepo } };
}

test('AT01 identical base/head is current ancestry', () => assert.equal(isCurrentCompareStatus('identical'), true));
test('AT02 ahead head is current ancestry', () => assert.equal(isCurrentCompareStatus('ahead'), true));
test('AT03 behind head fails stale', () => assert.equal(classifyCompareStatus('behind'), 'STALE_BASE'));
test('AT04 diverged head fails stale', () => assert.equal(classifyCompareStatus('diverged'), 'STALE_BASE'));
test('AT05 unknown compare status blocks', () => assert.equal(classifyCompareStatus('mystery'), 'BLOCKED_UNKNOWN_COMPARE'));
test('AT06 expected head mismatch fails', () => assert.throws(() => assertExpectedHead('a'.repeat(40), 'b'.repeat(40)), /HEAD_MOVED/));
test('AT07 exact head match passes', () => assert.equal(assertExpectedHead('a'.repeat(40), 'a'.repeat(40)), true));
test('AT08 fork pull is not same-repository authority', () => assert.equal(sameRepositoryPull(pr(1, 'main', 'fork', 'open', { full_name: 'other/repo' }), repo), false));
test('AT09 same-repo pull qualifies', () => assert.equal(sameRepositoryPull(pr(1, 'main', 'feature'), repo), true));
test('AT10 append managed block preserves body', () => {
  const next = replaceManagedBlock('Human scope', `${START_MARKER}\nreceipt\n${END_MARKER}`);
  assert.match(next, /^Human scope/);
  assert.match(next, /receipt/);
});
test('AT11 refresh managed block preserves surrounding prose', () => {
  const body = `Before\n\n${START_MARKER}\nold\n${END_MARKER}\n\nAfter`;
  const next = replaceManagedBlock(body, `${START_MARKER}\nnew\n${END_MARKER}`);
  assert.match(next, /^Before/);
  assert.match(next, /new/);
  assert.doesNotMatch(next, /old/);
  assert.match(next, /After$/);
});
test('AT12 duplicate markers block metadata mutation', () => assert.throws(() => replaceManagedBlock(`${START_MARKER}${START_MARKER}${END_MARKER}`, 'x'), /MALFORMED/));
test('AT13 orphan start marker blocks', () => assert.throws(() => replaceManagedBlock(`${START_MARKER}x`, 'x'), /MALFORMED/));
test('AT14 orphan end marker blocks', () => assert.throws(() => replaceManagedBlock(`x${END_MARKER}`, 'x'), /MALFORMED/));
test('AT15 proof subject equals live head', () => {
  const block = continuityBlock({ repository: repo, prNumber: 7, rootBaseRef: 'main', rootBaseSha: '1'.repeat(40), baseRef: 'main', baseSha: '1'.repeat(40), headRef: 'feature', headSha: '2'.repeat(40), continuityState: 'CURRENT', proofState: 'EXACT_HEAD_PROOF_SEPARATE' });
  assert.ok(block.includes('proof_subject: `' + '2'.repeat(40) + '`'));
});
test('AT16 receipt explicitly denies merge authority', () => assert.match(continuityBlock({ repository: repo, prNumber: 1, rootBaseRef: 'main', rootBaseSha: '1', baseRef: 'main', baseSha: '1', headRef: 'x', headSha: '2', continuityState: 'CURRENT', proofState: 'SEPARATE' }), /merge_authority: \*\*false\*\*/));
test('AT17 receipt explicitly denies deploy authority', () => assert.match(continuityBlock({ repository: repo, prNumber: 1, rootBaseRef: 'main', rootBaseSha: '1', baseRef: 'main', baseSha: '1', headRef: 'x', headSha: '2', continuityState: 'CURRENT', proofState: 'SEPARATE' }), /deploy_authority: \*\*false\*\*/));
test('AT18 stacked dependency graph rolls parent before child', () => assert.deepEqual(collectRolloverOrder([pr(10, 'main', 'parent'), pr(11, 'parent', 'child')]), [10, 11]));
test('AT19 unrelated stack is excluded', () => assert.deepEqual(collectRolloverOrder([pr(10, 'other', 'child')]), []));
test('AT20 cyclic malformed stack terminates once per pull', () => assert.deepEqual(collectRolloverOrder([pr(1, 'main', 'a'), pr(2, 'a', 'main')]), [1, 2]));
test('schema remains stable', () => assert.equal(SCHEMA, 'juss/pr-continuity@v1'));

test("update-branch rejection: repository rules", () => assert.equal(classifyUpdateBranchRejection({"message":"Repository rule violations found\nCannot update this protected ref."}, "a", "a"), "BLOCKED_REPOSITORY_RULES"));
test("update-branch rejection: linear history", () => assert.equal(classifyUpdateBranchRejection({"message":"This branch must not contain merge commits."}, "a", "a"), "BLOCKED_REPOSITORY_RULES"));
test("update-branch rejection: conflict", () => assert.equal(classifyUpdateBranchRejection({"message":"merge conflict between base and head"}, "a", "a"), "BLOCKED_MERGE_CONFLICT"));
test("update-branch rejection: head moved", () => assert.equal(classifyUpdateBranchRejection({"message":"merge conflict between base and head"}, "a", "b"), "BLOCKED_HEAD_MOVED"));
test("update-branch rejection: unknown", () => assert.equal(classifyUpdateBranchRejection({"message":"unrecognized validation failure"}, "a", "a"), "BLOCKED_UPDATE_REJECTED"));
test("update-branch rejection: missing body", () => assert.equal(classifyUpdateBranchRejection(null, "a", "a"), "BLOCKED_UPDATE_REJECTED"));
test("update-branch rejection: unknown provider text", () => assert.equal(classifyUpdateBranchRejection({"message":"reflected secret-like example"}, "a", "a"), "BLOCKED_UPDATE_REJECTED"));

test('live target branch, not cached PR base, determines ancestry', async () => {
  const snapshot = 'a'.repeat(40), live = 'b'.repeat(40), head = 'c'.repeat(40);
  const candidate = { ...pr(1, 'main', 'feature'), base: { ...pr(1, 'main', 'feature').base, sha: snapshot }, head: { ...pr(1, 'main', 'feature').head, sha: head } };
  const observed = await resolveLiveBaseComparison(repo, candidate, async (r, ref) => {
    assert.equal(r, repo); assert.equal(ref, 'main'); return live;
  }, async (r, base, subject) => {
    assert.equal(base, live); assert.equal(subject, head); return 'diverged';
  });
  assert.deepEqual(observed, { baseSha: live, status: 'diverged' });
});
test('base movement during comparison invalidates the observation', async () => {
  const candidate = { ...pr(1, 'main', 'feature'), head: { ...pr(1, 'main', 'feature').head, sha: 'c'.repeat(40) } };
  let reads = 0;
  await assert.rejects(resolveLiveBaseComparison(repo, candidate, async () => ++reads === 1 ? 'a'.repeat(40) : 'b'.repeat(40), async () => 'ahead'), /LIVE_BASE_MOVED/);
});
test('missing live base fails before compare rather than trusting snapshot', async () => {
  const candidate = pr(1, 'main', 'feature');
  await assert.rejects(resolveLiveBaseComparison(repo, candidate, async () => null, async () => assert.fail('compare must not run')), /LIVE_BASE_SHA_REQUIRED/);
});

test("detector-only rollover classifies without writing or failing", () => {
  assert.equal(detectorState("ahead"), "CURRENT");
  assert.equal(detectorState("identical"), "CURRENT");
  assert.equal(detectorState("behind"), "STALE_BASE");
  assert.equal(detectorState("diverged"), "STALE_BASE");
  assert.equal(detectorState("ahead", false), "BLOCKED_FORK");
});

test('owner-dispatch metadata target binds exact same-repo open main PR and exact live SHAs', async () => {
  const { assertMetadataRefreshTarget } = await import('../scripts/pr-continuity.mjs');
  const main = 'a'.repeat(40), head = 'b'.repeat(40);
  const pull = pr(7, 'main', 'fix/example');
  pull.head.sha = head;
  const check = (candidate, liveMain = main, expectedHead = head, expectedMain = main, expectedNumber = 7) =>
    assertMetadataRefreshTarget({ repository: repo, pull: candidate, prNumber: expectedNumber, liveMain, expectedHead, expectedMain });
  assert.doesNotThrow(() => check(pull));
  assert.throws(() => check({ ...pull, state: 'closed' }), /METADATA_TARGET_NOT_OPEN_MAIN_PR/);
  assert.throws(() => check({ ...pull, base: { ...pull.base, ref: 'other' } }), /METADATA_TARGET_NOT_OPEN_MAIN_PR/);
  assert.throws(() => check({ ...pull, head: { ...pull.head, repo: { full_name: 'other/fork' } } }), /BLOCKED_FORK/);
  assert.throws(() => check(pull, 'c'.repeat(40)), /METADATA_MAIN_MOVED/);
  assert.throws(() => check(pull, main, 'c'.repeat(40)), /HEAD_MOVED/);
  assert.throws(() => check(pull, main, 'b923d11'), /METADATA_INPUT_REQUIRED/);
  assert.throws(() => check(pull, main, head, main, 8), /METADATA_TARGET_NOT_OPEN_MAIN_PR/);
});
