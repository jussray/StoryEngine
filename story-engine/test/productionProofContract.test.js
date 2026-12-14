import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const proofWorkflow = readFileSync(
  join(__dirname, '..', '..', '.github', 'workflows', 'story-engine-production-proof.yml'),
  'utf8'
);
const signalWorkflow = readFileSync(
  join(__dirname, '..', '..', '.github', 'workflows', 'story-engine-production-signal.yml'),
  'utf8'
);
const l99CiWorkflow = readFileSync(
  join(__dirname, '..', '..', '.github', 'workflows', 'l99-story-engine.yml'),
  'utf8'
);

function jobPrefix(source, jobName) {
  const marker = `  ${jobName}:`;
  const index = source.indexOf(marker);
  assert.notEqual(index, -1, `${jobName} must exist`);
  const remainder = source.slice(index + marker.length);
  const nextJobOffset = remainder.search(/\n  [A-Za-z0-9_-]+:\n/);
  return nextJobOffset === -1
    ? source.slice(index)
    : source.slice(index, index + marker.length + nextJobOffset);
}

test('deployment status and manual recovery terminate in a secret-free signal workflow', () => {
  assert.match(signalWorkflow, /\non:\s*\n\s+deployment_status:/);
  assert.match(signalWorkflow, /workflow_dispatch:/);
  assert.ok(signalWorkflow.includes("trust: 'untrusted-input'"));
  assert.ok(signalWorkflow.includes('name: storyengine-production-signal-${{ github.run_attempt }}'));
  assert.doesNotMatch(signalWorkflow, /environment:\s*[\s\S]*name:\s+production/);
  assert.doesNotMatch(signalWorkflow, /STORYENGINE_PRODUCTION_PLAYWRIGHT_API_KEY/);
  assert.doesNotMatch(signalWorkflow, /STORYENGINE_PRODUCTION_SCOPED_API_KEY/);
  assert.doesNotMatch(signalWorkflow, /STORYENGINE_PRODUCTION_ORIGIN/);
});

test('secret-bearing proof is sourced only through workflow_run from the named signal workflow', () => {
  assert.match(proofWorkflow, /\non:\s*\n\s+workflow_run:/);
  assert.ok(proofWorkflow.includes('- StoryEngine Production Signal'));
  assert.ok(proofWorkflow.includes('- completed'));
  assert.ok(proofWorkflow.includes('name: storyengine-production-signal-${{ github.event.workflow_run.run_attempt }}'));
  assert.doesNotMatch(proofWorkflow, /\n\s+deployment_status:/);
  assert.doesNotMatch(proofWorkflow, /\n\s+workflow_dispatch:/);
});

test('nonqualifying skipped signal runs become a clean no-op before artifact download or production access', () => {
  const authorize = jobPrefix(proofWorkflow, 'authorize-signal');
  assert.match(authorize, /Classify upstream signal execution[\s\S]+Check out trusted default branch\n        if: .*signal_available == 'true'/);
  assert.ok(authorize.includes('/actions/runs/${runId}/attempts/${attempt}/jobs?per_page=100'));
  assert.ok(authorize.includes("job?.name || '').trim() === 'emit-signal'"));
  assert.ok(authorize.includes("if (conclusion === 'skipped')"));
  assert.ok(authorize.includes("appendFileSync(process.env.GITHUB_OUTPUT, 'signal_available=false\\n')"));
  assert.ok(authorize.includes("if (conclusion !== 'success')"));
  assert.ok(authorize.includes("appendFileSync(process.env.GITHUB_OUTPUT, 'signal_available=true\\n')"));
  assert.ok(authorize.includes("if: ${{ steps.classify.outputs.signal_available == 'true' }}"));
  assert.ok(authorize.includes('SIGNAL_AVAILABLE: ${{ steps.classify.outputs.signal_available }}'));
  assert.ok(authorize.includes('No qualifying production signal; production verification is a clean no-op.'));
  assert.ok(authorize.includes("echo 'authorized=false' >> \"$GITHUB_OUTPUT\""));
});

function runSignalClassifier({ attempt = '2', jobs = [{ name: 'emit-signal', conclusion: 'success' }] } = {}) {
  const source = jobPrefix(proofWorkflow, 'authorize-signal')
    .split(/      - name: Classify upstream signal execution\n/)[1]
    .match(/<<'NODE'\n([\s\S]*?)^          NODE$/m)?.[1];
  assert.ok(source, 'extracts the actual inline workflow script');
  const dir = mkdtempSync(join(tmpdir(), 'story-proof-'));
  const output = join(dir, 'output');
  const mock = `
    globalThis.fetch = async url => {
      if (url !== 'https://api.github.com/repos/example/StoryEngine/actions/runs/42/attempts/2/jobs?per_page=100') {
        throw new Error('wrong workflow attempt requested: ' + url);
      }
      return { ok: true, json: async () => ({ jobs: ${JSON.stringify(jobs)} }) };
    };
  `;
  try {
    const result = spawnSync(process.execPath, ['--input-type=module'], {
      input: mock + source,
      env: {
        GITHUB_OUTPUT: output,
        REPOSITORY: 'example/StoryEngine',
        GH_TOKEN: 'fake-token',
        TRIGGERING_RUN_ID: '42',
        TRIGGERING_RUN_ATTEMPT: attempt
      },
      encoding: 'utf8'
    });
    assert.ifError(result.error);
    return { ...result, signalOutput: result.status === 0 ? readFileSync(output, 'utf8') : null };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('classifier requests exactly the attempt that triggered Proof', () => {
  for (const [conclusion, expected] of [['success', 'true'], ['skipped', 'false']]) {
    const result = runSignalClassifier({ jobs: [{ name: 'emit-signal', conclusion }] });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.signalOutput.trim(), 'signal_available=' + expected);
  }
});

test('classifier rejects absent or ambiguous attempt results', () => {
  for (const attempt of ['', '0', '2/other']) {
    const result = runSignalClassifier({ attempt });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /workflow run or attempt identity is invalid/);
  }
  for (const jobs of [[], [
    { name: 'emit-signal', conclusion: 'success' },
    { name: 'emit-signal', conclusion: 'skipped' }
  ]]) {
    const result = runSignalClassifier({ jobs });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /upstream emit-signal job is missing or ambiguous/);
  }
});

test('only authorized production verification jobs enter the shared queued concurrency membrane', () => {
  const workflowHeader = proofWorkflow.slice(0, proofWorkflow.indexOf('\njobs:'));
  assert.doesNotMatch(workflowHeader, /\nconcurrency:/);
  const authorize = jobPrefix(proofWorkflow, 'authorize-signal');
  const verify = jobPrefix(proofWorkflow, 'verify-production');
  assert.doesNotMatch(authorize, /concurrency:/);
  assert.match(
    verify,
    /concurrency:\s*\n\s+group:\s+storyengine-production-proof-production\s*\n\s+cancel-in-progress:\s+false\s*\n\s+queue:\s+max/
  );
});

test('trusted authorize job validates untrusted signal before production environment exists', () => {
  const authorize = jobPrefix(proofWorkflow, 'authorize-signal');
  assert.ok(authorize.includes('ref: main'));
  assert.ok(authorize.includes('storyengine-production-signal-${{ github.event.workflow_run.run_attempt }}'));
  assert.ok(authorize.includes("signal.trust !== 'untrusted-input'"));
  assert.ok(authorize.includes('signal run identity mismatch'));
  assert.ok(authorize.includes('/deployments/${deploymentId}'));
  assert.ok(authorize.includes('/statuses/${deploymentStatusId}'));
  assert.ok(authorize.includes("status.state !== 'success'"));
  assert.ok(authorize.includes("const deploymentEnvironment = String(deployment.environment || '').trim().toLowerCase()"));
  assert.ok(authorize.includes("const repositoryName = repository.split('/').pop()?.trim().toLowerCase() || ''"));
  assert.ok(authorize.includes("acceptedProductionEnvironments"));
  assert.ok(authorize.includes("'production'"));
  assert.ok(authorize.includes("`${repositoryName} / production`"));
  assert.ok(authorize.includes('deployment environment does not match signal'));
  assert.ok(authorize.includes('deployment SHA does not match signal release SHA'));
  assert.ok(authorize.includes('manual production proof is repository-owner only'));
  assert.ok(authorize.includes('git merge-base --is-ancestor "$release_sha" origin/main'));
  assert.doesNotMatch(authorize, /environment:\s*[\s\S]*name:\s+production/);
  assert.doesNotMatch(authorize, /STORYENGINE_PRODUCTION_PLAYWRIGHT_API_KEY/);
  assert.doesNotMatch(authorize, /STORYENGINE_PRODUCTION_SCOPED_API_KEY/);
});

test('deployment authorization accepts only Railway-created production success receipts', () => {
  const authorize = jobPrefix(proofWorkflow, 'authorize-signal');
  assert.ok(authorize.includes('status.creator?.login'));
  assert.ok(authorize.includes('status.performed_via_github_app?.slug'));
  assert.ok(authorize.includes("statusCreator === 'railway-app[bot]'"));
  assert.ok(authorize.includes("statusAppSlug === 'railway-app'"));
  assert.ok(authorize.includes('deployment status did not originate from Railway App'));
});

test('deployment authorization rejects stale, rerun, and cross-branch receipts', () => {
  const authorize = jobPrefix(proofWorkflow, 'authorize-signal');
  assert.ok(authorize.includes('TRIGGERING_HEAD_SHA: ${{ github.event.workflow_run.head_sha }}'));
  assert.ok(authorize.includes('TRIGGERING_HEAD_BRANCH: ${{ github.event.workflow_run.head_branch }}'));
  assert.ok(authorize.includes('TRIGGERING_RUN_ATTEMPT: ${{ github.event.workflow_run.run_attempt }}'));
  assert.ok(authorize.includes('TRIGGERING_CURRENT_ACTOR: ${{ github.event.workflow_run.triggering_actor.login }}'));
  assert.ok(authorize.includes("String(signal.source_run_attempt || '') !== triggeringRunAttempt"));
  assert.ok(authorize.includes('signal run attempt mismatch'));
  assert.ok(authorize.includes("Number(triggeringRunAttempt) > 1 && triggeringCurrentActor !== owner"));
  assert.ok(authorize.includes('production signal reruns are repository-owner only'));
  assert.ok(authorize.includes('signal.observed_at'));
  assert.ok(authorize.includes('authorizationTime = Date.now()'));
  assert.ok(authorize.includes('production signal is stale at authorization time'));
  assert.ok(authorize.includes("triggeringHeadBranch !== 'main'"));
  assert.ok(authorize.includes('triggeringHeadSha !== releaseSha'));
  assert.ok(authorize.includes('deployment signal SHA does not match triggering workflow head SHA'));
  assert.ok(authorize.includes('statusCreatedAt'));
  assert.ok(authorize.includes('30 * 60 * 1000'));
  assert.ok(authorize.includes('deployment status is stale at authorization time'));
  assert.doesNotMatch(authorize, /TRIGGERING_RUN_CREATED_AT/);
});

test('downstream production proof reruns are bound to the current repository-owner initiator', () => {
  const authorize = jobPrefix(proofWorkflow, 'authorize-signal');
  assert.ok(authorize.includes('PROOF_TRIGGERING_ACTOR: ${{ github.triggering_actor }}'));
  assert.ok(authorize.includes('PROOF_RUN_ATTEMPT: ${{ github.run_attempt }}'));
  assert.ok(authorize.includes("const proofTriggeringActor = String(process.env.PROOF_TRIGGERING_ACTOR || '').trim()"));
  assert.ok(authorize.includes("const proofRunAttempt = String(process.env.PROOF_RUN_ATTEMPT || '').trim()"));
  assert.ok(authorize.includes('current production proof run attempt is missing'));
  assert.ok(authorize.includes('current production proof triggering actor is missing'));
  assert.ok(authorize.includes("Number(proofRunAttempt) > 1 && proofTriggeringActor.toLowerCase() !== owner.toLowerCase()"));
  assert.ok(authorize.includes('production proof reruns are repository-owner only'));
  assert.ok(authorize.includes('proof_run_attempt: proofRunAttempt'));
  assert.ok(authorize.includes('proof_triggering_actor: proofTriggeringActor'));
});

test('manual recovery authorizes only the current repository-owner initiator', () => {
  const authorize = jobPrefix(proofWorkflow, 'authorize-signal');
  assert.ok(authorize.includes("if (triggeringCurrentActor !== owner)"));
  assert.ok(authorize.includes('manual production proof is repository-owner only'));
  assert.ok(authorize.includes('triggering_actor: triggeringCurrentActor'));
  assert.ok(authorize.includes('triggering_run_attempt: triggeringRunAttempt'));
});

test('production environment is attached only after authorized signal output', () => {
  assert.ok(proofWorkflow.includes('needs: authorize-signal'));
  assert.ok(proofWorkflow.includes("if: ${{ needs.authorize-signal.outputs.authorized == 'true' }}"));
  assert.match(proofWorkflow, /verify-production:[\s\S]*environment:\s*[\s\S]*name:\s+production[\s\S]*deployment:\s+false/);
  const authorizeIndex = proofWorkflow.indexOf('authorize-signal:');
  const verifyIndex = proofWorkflow.indexOf('verify-production:');
  const environmentIndex = proofWorkflow.indexOf('name: production', verifyIndex);
  assert.ok(authorizeIndex >= 0 && verifyIndex > authorizeIndex && environmentIndex > verifyIndex);
});

test('release code is checked out only after exact SHA and main ancestry revalidation', () => {
  assert.ok(proofWorkflow.includes('[[ "$EXPECTED_RELEASE_SHA" =~ ^[0-9a-f]{40}$ ]]'));
  assert.ok(proofWorkflow.includes('git merge-base --is-ancestor "$EXPECTED_RELEASE_SHA" origin/main'));
  assert.ok(proofWorkflow.includes('git checkout --detach "$EXPECTED_RELEASE_SHA"'));
  assert.ok(proofWorkflow.includes('test "$(git rev-parse HEAD)" = "$EXPECTED_RELEASE_SHA"'));
  const ancestryIndex = proofWorkflow.indexOf('git merge-base --is-ancestor "$EXPECTED_RELEASE_SHA" origin/main');
  const checkoutIndex = proofWorkflow.indexOf('git checkout --detach "$EXPECTED_RELEASE_SHA"');
  assert.ok(ancestryIndex >= 0 && checkoutIndex > ancestryIndex);
});

test('production origin remains independently authorized before runtime proof', () => {
  assert.ok(
    proofWorkflow.includes("STORYENGINE_AUTHORIZED_PRODUCTION_ORIGIN: ${{ vars.STORYENGINE_PRODUCTION_ORIGIN || secrets.STORYENGINE_PRODUCTION_ORIGIN }}")
  );
  assert.ok(proofWorkflow.includes('evaluateProductionOriginAuthority('));
  assert.ok(proofWorkflow.includes('missing-independent-origin-authority'));
  assert.ok(proofWorkflow.includes('production-origin-authority-rejected'));
  assert.ok(proofWorkflow.includes('authorized_origin_present: Boolean(authorizedOrigin)'));
});

test('production proof validates Railway-native release and persistent-volume continuity', () => {
  assert.ok(proofWorkflow.includes("identity.release_sha_source !== 'railway-git'"));
  assert.ok(proofWorkflow.includes("identity.runtime_mode !== 'production'"));
  assert.ok(proofWorkflow.includes("identity.state_backend !== 'sqlite'"));
  assert.ok(proofWorkflow.includes("identity.persistence_contract !== 'explicit-mounted-path'"));
  assert.ok(proofWorkflow.includes('persistence_witness is missing or invalid'));
  assert.ok(proofWorkflow.includes('persistent storage witness changed before credentialed browser proof'));
  assert.ok(proofWorkflow.includes('persistent storage witness changed during browser proof'));
  assert.ok(proofWorkflow.includes('provider-runtime-identity-mismatch'));
  assert.ok(proofWorkflow.includes('provider-runtime-unreachable'));
});

test('production proof polls bounded runtime convergence and classifies the latest endpoint evidence', () => {
  assert.ok(proofWorkflow.includes('Promise.allSettled(['));
  assert.ok(proofWorkflow.includes('for (let attempt = 1; attempt <= 12; attempt += 1)'));
  assert.ok(proofWorkflow.includes('await delay(5_000)'));
  assert.ok(proofWorkflow.includes('class ReachableEndpointError extends Error'));
  assert.ok(proofWorkflow.includes('this.reachable = true'));
  assert.ok(proofWorkflow.includes('const endpointReached = result =>'));
  assert.ok(proofWorkflow.includes('result.reason.reachable === true'));
  assert.ok(proofWorkflow.includes('endpoint_reachability'));
  assert.ok(proofWorkflow.includes('lastObservation = lastReachable'));
  assert.ok(proofWorkflow.includes("lastReachable ? 'provider-runtime-identity-mismatch' : 'provider-runtime-unreachable'"));
  assert.ok(proofWorkflow.includes('bounded verification window'));
});

test('HTTP response headers establish reachability before body parsing can fail', () => {
  const fetchIndex = proofWorkflow.indexOf('const response = await fetch(`${origin}${path}`');
  const bodyReadIndex = proofWorkflow.indexOf('text = await response.text()', fetchIndex);
  const bodyFailureIndex = proofWorkflow.indexOf('response body read failed', fetchIndex);
  assert.ok(fetchIndex >= 0, 'runtime probe must fetch the endpoint');
  assert.ok(bodyReadIndex > fetchIndex, 'body reading must occur after an HTTP response exists');
  assert.ok(bodyFailureIndex > bodyReadIndex, 'body-read failure must be converted into reachable evidence');
  assert.ok(proofWorkflow.includes('throw new ReachableEndpointError(`${path} response body read failed: ${detail}`'));
  assert.ok(proofWorkflow.includes('{ status: response.status }'));
});

test('browser secrets remain step-scoped inside the trusted production job', () => {
  assert.ok(proofWorkflow.includes('PLAYWRIGHT_API_KEY: ${{ secrets.STORYENGINE_PRODUCTION_PLAYWRIGHT_API_KEY }}'));
  assert.ok(proofWorkflow.includes('PLAYWRIGHT_SCOPED_API_KEY: ${{ secrets.STORYENGINE_PRODUCTION_SCOPED_API_KEY }}'));
  assert.ok(proofWorkflow.includes('Revalidate authorized runtime immediately before credentialed browser proof'));
  const jobStart = proofWorkflow.indexOf('  verify-production:');
  const stepsStart = proofWorkflow.indexOf('\n    steps:', jobStart);
  assert.ok(jobStart >= 0 && stepsStart > jobStart);
  const jobHeader = proofWorkflow.slice(jobStart, stepsStart);
  assert.doesNotMatch(jobHeader, /STORYENGINE_PRODUCTION_PLAYWRIGHT_API_KEY/);
  assert.doesNotMatch(jobHeader, /STORYENGINE_PRODUCTION_SCOPED_API_KEY/);
});

test('verified v1 receipt preserves historical compatibility while adding deployment metadata', () => {
  assert.ok(proofWorkflow.includes("schema: 'juss/storyengine-production-proof@v1'"));
  assert.ok(proofWorkflow.includes('trigger_sha: process.env.PROOF_TRIGGER_SHA || expected'));
  assert.ok(proofWorkflow.includes('origin_authority_mode: process.env.ORIGIN_AUTHORITY_MODE || null'));
  assert.ok(proofWorkflow.includes('verified_at: verifiedAt'));
  assert.ok(proofWorkflow.includes('runtime_identity: identity'));
  assert.ok(proofWorkflow.includes("playwright: 'passed'"));
  assert.ok(proofWorkflow.includes('github_deployment_id: process.env.GITHUB_DEPLOYMENT_ID || null'));
  assert.ok(proofWorkflow.includes('signal_mode: process.env.SIGNAL_MODE || null'));
});

test('blocked v1 receipt preserves historical correlation fields and reason contract', () => {
  assert.ok(proofWorkflow.includes("schema: 'juss/storyengine-production-proof-blocked@v1'"));
  assert.ok(proofWorkflow.includes("reason: 'provider-release-not-converged'"));
  assert.ok(proofWorkflow.includes('reason_detail: reasonDetail'));
  assert.ok(proofWorkflow.includes('trigger_sha: triggerSha'));
  assert.ok(proofWorkflow.includes('production_origin: origin'));
  assert.ok(proofWorkflow.includes('authorized_origin_present: Boolean(authorizedOrigin)'));
  assert.ok(proofWorkflow.includes('event_name: process.env.GITHUB_EVENT_NAME || null'));
  assert.ok(proofWorkflow.includes('last_observation: lastObservation'));
});

test('blocked and verified states retain machine-readable and browser evidence', () => {
  assert.ok(proofWorkflow.includes('production-proof-blocked.json'));
  assert.ok(proofWorkflow.includes('production-runtime-before.json'));
  assert.ok(proofWorkflow.includes('production-proof-summary.json'));
  assert.ok(proofWorkflow.includes('github_deployment_id'));
  assert.ok(proofWorkflow.includes('actions/upload-artifact@v4'));
  assert.ok(proofWorkflow.includes('story-engine/playwright-report/'));
  assert.ok(proofWorkflow.includes('story-engine/test-results/'));
  assert.ok(proofWorkflow.includes('${{ github.run_attempt }}'));
  assert.ok(proofWorkflow.includes('retention-days: 90'));
});

test('L99 CI watches both sides of the trusted production handoff', () => {
  const proofMatches = l99CiWorkflow.match(/\.github\/workflows\/story-engine-production-proof\.yml/g) || [];
  const signalMatches = l99CiWorkflow.match(/\.github\/workflows\/story-engine-production-signal\.yml/g) || [];
  assert.equal(proofMatches.length, 2, 'production proof workflow must be watched on push and pull_request');
  assert.equal(signalMatches.length, 2, 'production signal workflow must be watched on push and pull_request');
});


test('nonqualifying deployment statuses are filtered at job scheduling without changing trusted proof', () => {
  const emit = jobPrefix(signalWorkflow, 'emit-signal');
  const beforeRunner = emit.slice(0, emit.indexOf('runs-on:'));
  assert.ok(beforeRunner.includes("github.event_name == 'workflow_dispatch' ||"));
  assert.ok(beforeRunner.includes("github.event_name == 'deployment_status' &&"));
  assert.ok(beforeRunner.includes("github.event.deployment_status.state == 'success' &&"));
  assert.ok(beforeRunner.includes("(github.event.deployment.ref == 'main' || github.event.deployment.ref == 'refs/heads/main') &&"));
  assert.ok(beforeRunner.includes("(github.event.deployment.environment == 'production' || github.event.deployment.environment == 'StoryEngine / production')"));
  assert.ok(emit.includes("const qualifies = eventName === 'workflow_dispatch' || deploymentState === 'success'"));
  assert.ok(emit.includes("trust: 'untrusted-input'"));
});

test('non-success Railway deployment receipts no-op only after untrusted receipt validation', () => {
  const authorize = jobPrefix(proofWorkflow, 'authorize-signal');
  assert.ok(authorize.includes("if (triggeringEvent === 'deployment_status' && signal.qualifies !== true)"));
  assert.ok(authorize.includes("appendFileSync(process.env.GITHUB_OUTPUT, 'authorized=false\\n')"));
  assert.ok(authorize.includes('Non-success deployment signal state='));
  assert.ok(authorize.includes("if (triggeringEvent === 'workflow_dispatch' && signal.qualifies !== true)"));
  assert.ok(authorize.includes('manual production signal must be qualifying'));
  assert.ok(authorize.includes('if [ ! -f production-signal/authorized.json ]; then'));
  assert.ok(authorize.includes("status.state !== 'success'"));
  assert.ok(authorize.includes("acceptedProductionEnvironments"));
  assert.ok(authorize.includes('deployment environment does not match signal'));
});


test('canonical Railway production environment label is accepted narrowly', () => {
  const authorize = jobPrefix(proofWorkflow, 'authorize-signal');
  assert.ok(authorize.includes("const deploymentEnvironment = String(deployment.environment || '').trim().toLowerCase()"));
  assert.ok(authorize.includes("const repositoryName = repository.split('/').pop()?.trim().toLowerCase() || ''"));
  assert.ok(authorize.includes("const acceptedProductionEnvironments = new Set(["));
  assert.ok(authorize.includes("'production'"));
  assert.ok(authorize.includes("`${repositoryName} / production`"));
  assert.ok(authorize.includes("if (!acceptedProductionEnvironments.has(deploymentEnvironment))"));
  assert.ok(authorize.includes("const signaledEnvironment = String(signal.deployment_environment || '').trim().toLowerCase()"));
  assert.ok(authorize.includes('deployment environment does not match signal'));
});


test('non-main Railway deployment signals no-op instead of failing production proof', () => {
  const authorize = jobPrefix(proofWorkflow, 'authorize-signal');
  assert.ok(authorize.includes("if (triggeringEvent === 'deployment_status' && triggeringHeadBranch !== 'main')"));
  assert.ok(authorize.includes("appendFileSync(process.env.GITHUB_OUTPUT, 'authorized=false\\n')"));
  assert.ok(authorize.includes('Ignoring non-main deployment signal branch='));
});

test('production verdict job names VERIFIED vs NOT VERIFIED so a skipped proof cannot read as cleared', () => {
  const verdict = jobPrefix(proofWorkflow, 'production-verdict');
  assert.ok(verdict.includes('needs: [authorize-signal, verify-production]'));
  assert.ok(verdict.includes('if: ${{ always() }}'));
  assert.ok(verdict.includes("'Production verdict: VERIFIED'"));
  assert.ok(verdict.includes("'Production verdict: NOT VERIFIED (no qualifying signal)'"));
  assert.ok(verdict.includes("needs.verify-production.result == 'success'"));
  assert.doesNotMatch(verdict, /secrets\./);
  assert.doesNotMatch(verdict, /actions\/checkout/);
  const verifyIndex = proofWorkflow.indexOf('  verify-production:');
  const verdictIndex = proofWorkflow.indexOf('  production-verdict:');
  assert.ok(verdictIndex > verifyIndex);
});

test('independently retrieved deployment ref must be main even when the workflow head is main', () => {
  const authorize = jobPrefix(proofWorkflow, 'authorize-signal');
  const lookup = authorize.indexOf('const deployment = await deploymentResponse.json();');
  const refGate = authorize.indexOf("const deploymentRef = String(deployment.ref || '').trim();");
  const statusLookup = authorize.indexOf('const statusResponse = await fetch(');
  assert.ok(lookup >= 0 && refGate > lookup && statusLookup > refGate);
  assert.ok(authorize.includes("deploymentRef !== 'main' && deploymentRef !== 'refs/heads/main'"));
  assert.ok(authorize.includes('Ignoring deployment whose independently retrieved ref is not main.'));
  assert.ok(authorize.slice(refGate, statusLookup).includes("appendFileSync(process.env.GITHUB_OUTPUT, 'authorized=false\\n')"));
  assert.ok(authorize.slice(refGate, statusLookup).includes('process.exit(0);'));
});

test('signal scheduler predicate covers successful production and rejects preview and incomplete events', () => {
  const emit = jobPrefix(signalWorkflow, 'emit-signal');
  const match = emit.match(/if: >-\s*\$\{\{([\s\S]*?)\}\}\s*runs-on:/);
  assert.ok(match, 'scheduler condition must be present before runner allocation');
  const expression = match[1].replace(/\s+/g, ' ').trim();
  assert.equal(expression, "github.event_name == 'workflow_dispatch' || (github.event_name == 'deployment_status' && github.event.deployment_status.state == 'success' && (github.event.deployment.ref == 'main' || github.event.deployment.ref == 'refs/heads/main') && (github.event.deployment.environment == 'production' || github.event.deployment.environment == 'StoryEngine / production'))");
  // Interpret the actual GitHub expression with a deliberately tiny grammar:
  // string comparisons, parentheses, AND and OR only. No eval or code execution.
  const tokens = expression.match(/'[A-Za-z0-9 /_-]*'|github\.[a-z_.]+|==|&&|\|\||[()]/g);
  assert.equal(tokens.join('').replace(/\s/g, ''), expression.replace(/\s/g, ''));
  function qualifies(event, state, ref, environment) {
    const values = {
      'github.event_name': event,
      'github.event.deployment_status.state': state,
      'github.event.deployment.ref': ref,
      'github.event.deployment.environment': environment
    };
    let i = 0;
    function atom() {
      if (tokens[i] === '(') {
        i++;
        const result = or();
        assert.equal(tokens[i++], ')');
        return result;
      }
      const key = tokens[i++];
      assert.ok(Object.hasOwn(values, key));
      assert.equal(tokens[i++], '==');
      const literal = tokens[i++];
      assert.match(literal, /^'.*'$/);
      return String(values[key] ?? '').toLowerCase() === literal.slice(1, -1).toLowerCase();
    }
    function and() {
      let result = atom();
      while (tokens[i] === '&&') { i++; const right = atom(); result = result && right; }
      return result;
    }
    function or() {
      let result = and();
      while (tokens[i] === '||') { i++; const right = and(); result = result || right; }
      return result;
    }
    const result = or();
    assert.equal(i, tokens.length);
    return result;
  }
  const matrix = [
    ['deployment_status', 'success', 'main', 'production', true],
    ['deployment_status', 'success', 'refs/heads/main', 'StoryEngine / production', true],
    ['deployment_status', 'success', 'preview', 'production', false],
    ['deployment_status', 'success', 'main', 'preview', false],
    ['deployment_status', 'failure', 'main', 'production', false],
    ['deployment_status', 'pending', 'main', 'production', false],
    ['deployment_status', 'success', null, 'production', false],
    ['deployment_status', 'success', 'main', null, false],
    ['workflow_dispatch', null, null, null, true],
    ['pull_request', 'success', 'main', 'production', false]
  ];
  for (const [event, state, ref, env, expected] of matrix) {
    assert.equal(qualifies(event, state, ref, env), expected, JSON.stringify([event, state, ref, env]));
  }
});
