import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const repo = "jussray/StoryEngine";
const flows = {
  ".github/workflows/l99-story-engine.yml": {
    event: "push",
    jobs: new Map([["Node tests", "source"], ["Anthropic live smoke", "provider"]]),
  },
  ".github/workflows/story-engine-production-proof.yml": {
    event: "workflow_run",
    jobs: new Map([
      ["Authorize production signal on trusted main", "authority"],
      ["Verify exact StoryEngine production runtime", "provider"],
      ["Production verdict: FAILED (authorization)", "verdict"],
      ["Production verdict: FAILED (runtime proof)", "verdict"],
      ["Production verdict: VERIFIED", "verdict"],
      ["Production verdict: NOT VERIFIED (no production signal)", "verdict"],
      ["Production verdict: NOT VERIFIED (no qualifying signal)", "verdict"],
    ]),
  },
};

export function routeFailure({ trigger, run, main, payload }) {
  const decision = (classification, owner, next) => ({
    schema: "storyengine/ci-repair-routing@v1",
    classification, owner, next, repositoryMutated: false, providerMutated: false,
    runtimeVerified: false, paymentVerified: false,
  });
  const unknown = () => decision("unknown_job_metadata", "GitHub Actions operator", "Read the exact failed run before choosing a repair.");
  const flow = Object.hasOwn(flows, run?.path) ? flows[run.path] : null;
  if (!flow || ![trigger, run].every((r) =>
    Number.isSafeInteger(r?.id) && r.id > 0 && r.repository?.full_name === repo &&
    r.head_repository?.full_name === repo && r.head_branch === "main" &&
    r.path === run.path && r.event === flow.event && r.status === "completed" &&
    ["failure", "skipped"].includes(r.conclusion) && r.head_sha === main && /^[a-f0-9]{40}$/.test(r.head_sha) &&
    Number.isSafeInteger(r.run_attempt) && r.run_attempt > 0 && r.run_attempt === run.run_attempt
  ) || trigger.id !== run.id) {
    return decision("stale_or_unbound", "none", "Do not use stale or unbound evidence to repair current main.");
  }

  const { jobs, total_count: count } = payload ?? {};
  if (!Array.isArray(jobs) || jobs.length !== count || jobs.length > 100 ||
    new Set(jobs.map((job) => job?.name)).size !== jobs.length ||
    !jobs.every((job) => flow.jobs.has(job?.name) && job.status === "completed" &&
      job.run_id === run.id && job.run_attempt === run.run_attempt && job.head_sha === main)) return unknown();
  if (run.conclusion === "skipped") {
    if (count === 0 || jobs.every((job) => job.conclusion === "skipped")) {
      return decision(
        "workflow_skipped",
        "GitHub Actions operator",
        "Inspect exact path, branch, and job conditions plus required-check propagation; no source or provider repair is implied.",
      );
    }
    return unknown();
  }
  if (count === 0) return decision("workflow_no_jobs", "GitHub Actions operator", "Check workflow scheduling; no code failure was observed.");

  const failed = jobs.filter((job) => ["failure", "startup_failure", "timed_out", "action_required"].includes(job.conclusion));
  const causal = failed.filter((job) => flow.jobs.get(job.name) !== "verdict");
  if (causal.length !== 1) return unknown();
  const job = causal[0];
  if (!Array.isArray(job.steps)) return unknown();
  const failedMeaningful = job.steps.some((s) => s?.name !== "Set up job" && s?.conclusion === "failure");
  if (!failedMeaningful && (job.steps.length === 0 ||
    (job.steps[0]?.name === "Set up job" && job.steps[0]?.conclusion === "failure" &&
      job.steps.slice(1).every((s) => s?.conclusion === "skipped" || (s?.name === "Complete job" && s.conclusion === "success"))))) {
    return decision("runner_startup_failure", "GitHub Actions operator", "Review for an approved targeted retry; dependent provider jobs must not be restarted automatically.");
  }
  if (!failedMeaningful) return unknown();
  switch (flow.jobs.get(job.name)) {
    case "source":
      return decision("workflow_step_failure", "StoryEngine source maintainer", "Reproduce the first failing source step against the bound SHA; repair on a review branch.");
    case "authority":
      return decision("production_authority_failure", "StoryEngine release operator", "Compare exact signal and independently authorized production evidence; do not bypass the gate.");
    default:
      return decision("provider_proof_failure", "StoryEngine release operator", "Read redacted provider proof; do not change provider settings or claim runtime or payments are verified.");
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const read = (file) => JSON.parse(readFileSync(file, "utf8"));
  console.log(JSON.stringify(routeFailure({
    trigger: read(process.env.GITHUB_EVENT_PATH).workflow_run,
    run: read(process.argv[2]), payload: read(process.argv[3]), main: process.argv[4],
  }), null, 2));
}
