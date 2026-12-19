import { test } from "node:test";
import assert from "node:assert/strict";
import { routeFailure } from "../scripts/ci-repair-routing.mjs";

const repository = { full_name: "jussray/StoryEngine" };
const main = "a".repeat(40);
const step = (name, conclusion) => ({ name, conclusion });
function fixture({ proof = false, job = "Node tests", steps = [step("Run tests", "failure")] } = {}) {
  const run = { id: 17, repository, head_repository: repository, head_branch: "main",
    path: proof ? ".github/workflows/story-engine-production-proof.yml" : ".github/workflows/l99-story-engine.yml",
    event: proof ? "workflow_run" : "push", status: "completed", conclusion: "failure", head_sha: main, run_attempt: 1 };
  return { trigger: { ...run }, run, main, payload: { total_count: 1, jobs: [{
    name: job, conclusion: "failure", status: "completed", run_id: 17, run_attempt: 1, head_sha: main, steps,
  }] } };
}

test("routes an observed source step failure and does not claim runtime or payment proof", () => {
  const result = routeFailure(fixture());
  assert.equal(result.classification, "workflow_step_failure");
  assert.equal(result.repositoryMutated, false);
  assert.equal(result.providerMutated, false);
  assert.equal(result.runtimeVerified, false);
  assert.equal(result.paymentVerified, false);
});
test("routes startup failure without treating it as a source defect", () => {
  for (const steps of [[], [step("Set up job", "failure"), step("Checkout", "skipped")]]) {
    assert.equal(routeFailure(fixture({ steps })).classification, "runner_startup_failure");
  }
});
test("routes skipped workflows to an operator without claiming source or runtime failure", () => {
  const empty = fixture();
  empty.run.conclusion = "skipped";
  empty.trigger.conclusion = "skipped";
  empty.payload = { jobs: [], total_count: 0 };
  const noJobs = routeFailure(empty);
  assert.equal(noJobs.classification, "workflow_skipped");
  assert.equal(noJobs.owner, "GitHub Actions operator");
  assert.equal(noJobs.repositoryMutated, false);
  assert.equal(noJobs.providerMutated, false);
  assert.equal(noJobs.runtimeVerified, false);
  assert.equal(noJobs.paymentVerified, false);

  const allSkipped = fixture();
  allSkipped.run.conclusion = "skipped";
  allSkipped.trigger.conclusion = "skipped";
  allSkipped.payload.jobs[0].conclusion = "skipped";
  allSkipped.payload.jobs[0].steps = [step("Run tests", "skipped")];
  assert.equal(routeFailure(allSkipped).classification, "workflow_skipped");
});
test("fails closed when a skipped workflow has mixed job outcomes", () => {
  const f = fixture();
  f.run.conclusion = "skipped";
  f.trigger.conclusion = "skipped";
  f.payload.jobs[0].conclusion = "success";
  assert.equal(routeFailure(f).classification, "unknown_job_metadata");
});
test("no jobs is separate from startup failure", () => {
  const f = fixture();
  f.payload = { jobs: [], total_count: 0 };
  assert.equal(routeFailure(f).classification, "workflow_no_jobs");
});
test("keeps release authority and runtime proof separate", () => {
  assert.equal(routeFailure(fixture({ proof: true, job: "Authorize production signal on trusted main" })).classification, "production_authority_failure");
  assert.equal(routeFailure(fixture({ proof: true, job: "Verify exact StoryEngine production runtime" })).classification, "provider_proof_failure");
});
test("downstream proof verdict does not hide the causal authority job", () => {
  const f = fixture({ proof: true, job: "Authorize production signal on trusted main" });
  f.payload.jobs.push({ ...f.payload.jobs[0], name: "Production verdict: FAILED (authorization)" });
  f.payload.total_count++;
  assert.equal(routeFailure(f).classification, "production_authority_failure");
});
test("provider smoke failure is not source repair authority", () => {
  assert.equal(routeFailure(fixture({ job: "Anthropic live smoke" })).classification, "provider_proof_failure");
});
for (const [name, mutate, expected] of [
  ["stale main", f => { f.main = "b".repeat(40); }, "stale_or_unbound"],
  ["fork", f => { f.trigger.head_repository = { full_name: "other/StoryEngine" }; }, "stale_or_unbound"],
  ["wrong workflow", f => { f.run.path = ".github/workflows/deploy.yml"; }, "stale_or_unbound"],
  ["new run attempt", f => { f.run.run_attempt++; }, "stale_or_unbound"],
  ["incomplete jobs", f => { f.payload.total_count++; }, "unknown_job_metadata"],
  ["unrecognized job", f => { f.payload.jobs[0].name = "deploy"; }, "unknown_job_metadata"],
  ["mixed run attempt", f => { f.payload.jobs[0].run_attempt++; }, "unknown_job_metadata"],
  ["missing steps", f => { delete f.payload.jobs[0].steps; }, "unknown_job_metadata"],
]) {
  test(`fails closed on ${name}`, () => {
    const f = fixture();
    mutate(f);
    assert.equal(routeFailure(f).classification, expected);
  });
}
