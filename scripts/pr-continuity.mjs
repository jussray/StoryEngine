import fs from 'node:fs';
import path from 'node:path';

export const START_MARKER = '<!-- pr-continuity:start -->';
export const END_MARKER = '<!-- pr-continuity:end -->';
export const SCHEMA = 'juss/pr-continuity@v1';

export const isCurrentCompareStatus = (status) => status === 'ahead' || status === 'identical';
export function classifyCompareStatus(status) {
  if (isCurrentCompareStatus(status)) return 'CURRENT';
  if (status === 'behind' || status === 'diverged') return 'STALE_BASE';
  return 'BLOCKED_UNKNOWN_COMPARE';
}
export function classifyUpdateBranchRejection(payload, previousHead, currentHead) {
  if (previousHead && currentHead && previousHead !== currentHead) return 'BLOCKED_HEAD_MOVED';
  const message = typeof payload?.message === 'string' ? payload.message : '';
  if (/repository rule violations found|cannot update this protected ref|this branch must not contain merge commits|missing successful active production deployment|changes must be made through a pull request|waiting for code scanning results/i.test(message)) return 'BLOCKED_REPOSITORY_RULES';
  if (/merge conflict between base and head|merge conflicts?/i.test(message)) return 'BLOCKED_MERGE_CONFLICT';
  return 'BLOCKED_UPDATE_REJECTED';
}
export function assertExpectedHead(expected, actual) {
  if (!expected || expected !== actual) throw new Error(`HEAD_MOVED: expected ${expected || '<missing>'}, live ${actual || '<missing>'}`);
  return true;
}
export function replaceManagedBlock(body = '', block) {
  const starts = body.split(START_MARKER).length - 1;
  const ends = body.split(END_MARKER).length - 1;
  if (!starts && !ends) return `${body.trimEnd()}${body.trimEnd() ? '\n\n' : ''}${block}\n`;
  if (starts !== 1 || ends !== 1) throw new Error('MALFORMED_CONTINUITY_MARKERS');
  const start = body.indexOf(START_MARKER);
  const end = body.indexOf(END_MARKER);
  if (start > end) throw new Error('MALFORMED_CONTINUITY_MARKERS');
  const before = body.slice(0, start).trimEnd();
  const after = body.slice(end + END_MARKER.length).trimStart();
  return `${before}${before ? '\n\n' : ''}${block}${after ? `\n\n${after}` : '\n'}`;
}
export function continuityBlock(v) {
  return [
    START_MARKER,
    '## PR Continuity Receipt', '',
    `- schema: \`${SCHEMA}\``,
    `- repository: \`${v.repository}\``,
    `- pull_request: \`#${v.prNumber}\``,
    `- root_base: \`${v.rootBaseRef}@${v.rootBaseSha}\``,
    `- live_base: \`${v.baseRef}@${v.baseSha}\``,
    `- live_head: \`${v.headRef}@${v.headSha}\``,
    `- proof_subject: \`${v.headSha}\``,
    `- continuity: **${v.continuityState}**`,
    `- proof: **${v.proofState}**`,
    '- merge_authority: **false**',
    '- deploy_authority: **false**', '',
    '> Base/head movement expires predecessor exact-head CI, review, runtime, and browser proof. A successful rollover preserves history but does not donate green proof to the successor head.',
    END_MARKER,
  ].join('\n');
}
export function collectRolloverOrder(pulls, rootRef = 'main') {
  const queue = [rootRef], visitedRefs = new Set(), seenPulls = new Set(), order = [];
  while (queue.length) {
    const baseRef = queue.shift();
    if (visitedRefs.has(baseRef)) continue;
    visitedRefs.add(baseRef);
    for (const pr of pulls) {
      if (pr.state !== 'open' || pr.base?.ref !== baseRef || seenPulls.has(pr.number)) continue;
      seenPulls.add(pr.number);
      order.push(pr.number);
      if (pr.head?.ref) queue.push(pr.head.ref);
    }
  }
  return order;
}
export const sameRepositoryPull = (pr, repository) => pr?.head?.repo?.full_name === repository && pr?.base?.repo?.full_name === repository;

const env = (name, fallback = '') => process.env[name] || fallback;
const artifactPath = () => env('ARTIFACT_PATH', 'artifacts/pr-continuity.json');
function writeReceipt(value) {
  const target = path.resolve(artifactPath());
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, `${JSON.stringify(value, null, 2)}\n`);
}
async function github(pathname, { method = 'GET', body, allow = [] } = {}) {
  const token = env('GITHUB_TOKEN');
  if (!token) throw new Error('GITHUB_TOKEN_REQUIRED');
  const response = await fetch(`https://api.github.com${pathname}`, {
    method,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'juss-pr-continuity-v1',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let payload;
  try { payload = text ? JSON.parse(text) : null; } catch { payload = { message: text }; }
  if (!response.ok && !allow.includes(response.status)) throw new Error(`GITHUB_API_${response.status}: ${payload?.message || pathname}`);
  return { status: response.status, payload };
}
const getPull = async (repo, n) => (await github(`/repos/${repo}/pulls/${n}`)).payload;
const branchSha = async (repo, ref) => (await github(`/repos/${repo}/branches/${encodeURIComponent(ref)}`)).payload.commit.sha;
const compare = async (repo, base, head) => (await github(`/repos/${repo}/compare/${base}...${head}`)).payload.status;
export async function resolveLiveBaseComparison(repo, pr, readBranch = branchSha, compareHeads = compare) {
  if (!sameRepositoryPull(pr, repo)) throw new Error('BLOCKED_FORK');
  const ref = pr.base.ref;
  if (!ref) throw new Error('LIVE_BASE_REF_REQUIRED');
  const baseSha = await readBranch(repo, ref);
  if (!/^[a-f0-9]{40}$/i.test(baseSha || '')) throw new Error('LIVE_BASE_SHA_REQUIRED');
  const status = await compareHeads(repo, baseSha, pr.head.sha);
  if (await readBranch(repo, ref) !== baseSha) throw new Error('LIVE_BASE_MOVED');
  return { baseSha, status };
}
async function listOpenPulls(repo) {
  const all = [];
  for (let page = 1; page <= 10; page += 1) {
    const rows = (await github(`/repos/${repo}/pulls?state=open&per_page=100&page=${page}`)).payload;
    all.push(...rows);
    if (rows.length < 100) return all;
  }
  throw new Error('PULL_PAGINATION_LIMIT_EXCEEDED');
}
async function patchBody(repo, pr, block) {
  let next;
  try { next = replaceManagedBlock(pr.body || '', block); }
  catch (error) { return { updated: false, blocked: true, reason: error.message }; }
  if (next === (pr.body || '')) return { updated: false, blocked: false };
  await github(`/repos/${repo}/pulls/${pr.number}`, { method: 'PATCH', body: { body: next } });
  return { updated: true, blocked: false };
}
function blockFor(repo, pr, rootBaseRef, rootBaseSha, baseSha, continuityState, proofState) {
  return continuityBlock({
    repository: repo, prNumber: pr.number, rootBaseRef, rootBaseSha,
    baseRef: pr.base.ref, baseSha, headRef: pr.head.ref, headSha: pr.head.sha,
    continuityState, proofState,
  });
}
async function updateOnePull(repo, number, rootBaseRef) {
  let pr = await getPull(repo, number);
  const rootBaseSha = await branchSha(repo, rootBaseRef);
  if (!sameRepositoryPull(pr, repo)) {
    const metadata = await patchBody(repo, pr, blockFor(repo, pr, rootBaseRef, rootBaseSha, null, 'BLOCKED_FORK', 'BLOCKED'));
    return { number, state: 'BLOCKED_FORK', headRef: pr.head.ref, metadata };
  }
  let { baseSha, status } = await resolveLiveBaseComparison(repo, pr);
  if (isCurrentCompareStatus(status)) {
    const metadata = await patchBody(repo, pr, blockFor(repo, pr, rootBaseRef, rootBaseSha, baseSha, 'CURRENT', 'EXACT_HEAD_PROOF_SEPARATE'));
    return { number, state: metadata.blocked ? 'BLOCKED_METADATA' : 'CURRENT', headRef: pr.head.ref, headSha: pr.head.sha, metadata };
  }

  const before = pr.head.sha;
  const update = await github(`/repos/${repo}/pulls/${number}/update-branch`, { method: 'PUT', body: { expected_head_sha: before }, allow: [202, 422] });
  if (update.status === 422) {
    pr = await getPull(repo, number);
    ({ baseSha, status } = sameRepositoryPull(pr, repo) ? await resolveLiveBaseComparison(repo, pr) : { baseSha: null, status: 'fork' });
    if (isCurrentCompareStatus(status)) return updateOnePull(repo, number, rootBaseRef);
    const rejectionState = classifyUpdateBranchRejection(update.payload, before, pr.head.sha);
    const metadata = await patchBody(repo, pr, blockFor(repo, pr, rootBaseRef, rootBaseSha, baseSha, rejectionState, 'BLOCKED'));
    return { number, state: metadata.blocked ? 'BLOCKED_METADATA' : rejectionState, headRef: pr.head.ref, headSha: pr.head.sha, metadata, providerStatus: update.status };
  }

  for (let attempt = 0; attempt < 15; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    pr = await getPull(repo, number);
    ({ baseSha, status } = await resolveLiveBaseComparison(repo, pr));
    if (pr.head.sha !== before && isCurrentCompareStatus(status)) break;
  }
  ({ baseSha, status } = await resolveLiveBaseComparison(repo, pr));
  let state = isCurrentCompareStatus(status) ? (pr.head.sha !== before ? 'ROLLED_FORWARD' : 'CURRENT_AFTER_RACE') : 'BLOCKED_UPDATE_TIMEOUT';
  const proofState = state === 'ROLLED_FORWARD' ? 'REVERIFY_REQUIRED' : (state === 'CURRENT_AFTER_RACE' ? 'EXACT_HEAD_PROOF_SEPARATE' : 'BLOCKED');
  const metadata = await patchBody(repo, pr, blockFor(repo, pr, rootBaseRef, rootBaseSha, baseSha, state, proofState));
  if (metadata.blocked) state = 'BLOCKED_METADATA';
  return { number, state, headRef: pr.head.ref, headBefore: before, headSha: pr.head.sha, metadata };
}

export async function auditMode() {
  const repo = env('GITHUB_REPOSITORY'), prNumber = Number(env('PR_NUMBER')), expectedHead = env('EXPECTED_HEAD_SHA'), rootBaseRef = env('ROOT_BASE_REF', 'main');
  if (!repo || !prNumber) throw new Error('AUDIT_INPUT_REQUIRED');
  const pr = await getPull(repo, prNumber);
  assertExpectedHead(expectedHead, pr.head.sha);
  if (!sameRepositoryPull(pr, repo)) {
    writeReceipt({ schema: SCHEMA, mode: 'audit', repository: repo, prNumber, state: 'BLOCKED_FORK', authorizesMerge: false, authorizesDeploy: false });
    throw new Error('BLOCKED_FORK');
  }
  const { baseSha, status } = await resolveLiveBaseComparison(repo, pr), state = classifyCompareStatus(status);
  const receipt = {
    schema: SCHEMA, mode: 'audit', repository: repo, prNumber,
    rootBaseRef, rootBaseSha: await branchSha(repo, rootBaseRef),
    baseRef: pr.base.ref, baseSha, headRef: pr.head.ref, headSha: pr.head.sha,
    compareStatus: status, state, proofSubjectSha: pr.head.sha,
    predecessorProofExpiresOnHeadMove: true, authorizesMerge: false, authorizesDeploy: false,
  };
  writeReceipt(receipt);
  if (state !== 'CURRENT') throw new Error(`${state}: ${baseSha} is not an ancestor of ${pr.head.sha}`);
  console.log(JSON.stringify(receipt));
}

const metadataSha = /^[a-f0-9]{40}$/;
export function assertMetadataRefreshTarget({ repository, pull, prNumber, liveMain, expectedHead, expectedMain }) {
  if (!repository || !Number.isSafeInteger(prNumber) || prNumber < 1 ||
      !metadataSha.test(expectedHead || '') || !metadataSha.test(expectedMain || '')) {
    throw new Error('METADATA_INPUT_REQUIRED');
  }
  if (pull?.number !== prNumber || pull.state !== 'open' || pull.base?.ref !== 'main') {
    throw new Error('METADATA_TARGET_NOT_OPEN_MAIN_PR');
  }
  if (!sameRepositoryPull(pull, repository)) throw new Error('BLOCKED_FORK');
  if (liveMain !== expectedMain) throw new Error('METADATA_MAIN_MOVED');
  assertExpectedHead(expectedHead, pull.head.sha);
}

export async function metadataMode() {
  const repo = env('GITHUB_REPOSITORY'), rawNumber = env('PR_NUMBER'), prNumber = Number(rawNumber);
  const expectedHead = env('EXPECTED_HEAD_SHA'), expectedMain = env('EXPECTED_ROOT_BASE_SHA');
  const rootBaseRef = 'main';
  if (!repo || !/^[1-9][0-9]*$/.test(rawNumber) || !Number.isSafeInteger(prNumber) ||
      !metadataSha.test(expectedHead) || !metadataSha.test(expectedMain) ||
      env('DISPATCH_SHA') !== expectedMain) throw new Error('METADATA_INPUT_REQUIRED');
  const pr = await getPull(repo, prNumber), rootBaseSha = await branchSha(repo, rootBaseRef);
  const check = (pull, liveMain) => assertMetadataRefreshTarget({
    pull, repository: repo, prNumber, liveMain, expectedHead, expectedMain,
  });
  check(pr, rootBaseSha);
  const observed = await resolveLiveBaseComparison(repo, pr);
  if (observed.baseSha !== rootBaseSha) throw new Error('METADATA_MAIN_MOVED');
  const state = classifyCompareStatus(observed.status);
  // Refresh the body and authority inputs again immediately before requesting the patch.
  // GitHub PR-body updates do not provide an atomic head/base compare-and-swap.
  const latest = await getPull(repo, prNumber);
  check(latest, await branchSha(repo, rootBaseRef));
  const metadata = await patchBody(repo, latest, blockFor(repo, latest, rootBaseRef, rootBaseSha, observed.baseSha, state, state === 'CURRENT' ? 'EXACT_HEAD_PROOF_SEPARATE' : 'REVERIFY_OR_ROLLOVER_REQUIRED'));
  const receipt = { schema: SCHEMA, mode: 'metadata', repository: repo, prNumber,
    rootBaseSha, headSha: expectedHead, state, metadata, authorizesMerge: false, authorizesDeploy: false };
  writeReceipt(receipt);
  if (metadata.blocked) throw new Error(`METADATA_BLOCKED: ${metadata.reason}`);
  console.log(JSON.stringify(receipt));
}

export function detectorState(compareStatus, sameRepository = true) {
  if (!sameRepository) return 'BLOCKED_FORK';
  return classifyCompareStatus(compareStatus);
}

export async function rolloverMode() {
  // Detector-only (founder ruling 2026-12-16, clear the gates): the linear-
  // history ruleset rejects update-branch merge commits, so rollover writes
  // can never succeed and only manufactured a standing red on every main
  // push. Rollover now observes and receipts stale/blocked PRs without
  // writing branches or bodies and without failing the run. The exact-head
  // audit gate remains strict: a stale PR still cannot merge as current.
  const repo = env('GITHUB_REPOSITORY'), rootBaseRef = env('ROOT_BASE_REF', 'main');
  if (!repo) throw new Error('GITHUB_REPOSITORY_REQUIRED');
  const order = collectRolloverOrder(await listOpenPulls(repo), rootBaseRef), results = [];
  for (const number of order) {
    const pr = await getPull(repo, number);
    const sameRepository = sameRepositoryPull(pr, repo);
    const observed = sameRepository ? await resolveLiveBaseComparison(repo, pr) : null;
    results.push({
      number,
      state: detectorState(observed?.status, sameRepository),
      headRef: pr.head.ref,
      headSha: pr.head.sha,
      baseRef: pr.base.ref,
      baseSha: observed?.baseSha ?? null,
      compareStatus: observed?.status ?? null,
    });
  }
  const stale = results.filter((r) => r.state !== 'CURRENT');
  const receipt = {
    schema: SCHEMA, mode: 'rollover', detectorOnly: true, repository: repo, rootBaseRef,
    rootBaseSha: await branchSha(repo, rootBaseRef), order, results,
    staleCount: stale.length,
    predecessorProofExpiresOnHeadMove: true, authorizesMerge: false, authorizesDeploy: false,
  };
  writeReceipt(receipt);
  console.log(JSON.stringify(receipt));
}

async function main() {
  const mode = process.argv[2];
  if (mode === 'audit') return auditMode();
  if (mode === 'metadata') return metadataMode();
  if (mode === 'rollover') return rolloverMode();
  throw new Error('Usage: node scripts/pr-continuity.mjs <audit|metadata|rollover>');
}
if (import.meta.url === new URL(`file://${process.argv[1]}`).href) main().catch((error) => { console.error(error.stack || error.message); process.exit(1); });
