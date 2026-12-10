# StoryEngine deploy-convergence diagnosis — Production Proof run 48481116256 (2026-12-10, read-only)

Repository: `jussray/StoryEngine`, branch `main`, head `2155eb138c87375ae5e3b62791bf15e049ed4bd5` (PR #198).
Method: public GitHub REST via curl (branches, commits, compare, deployments + statuses) + live HTTP witnesses on both production origins + source read at the exact head. No connector calls, no GitHub writes, no dispatch, no code edits.
Prior diagnosis: `~/workspace/storyengine-proof-diag-20261209/REPORT.md` (origin-authority gate; at 22:35 EST production served `4f90480a`, deployment 8430062898).

## Verdict (one line)

**(b) Missed trigger.** Railway never deployed `2155eb13` — there is no deployment record for it at all — so production still runs its parent `1a63be3b` and the proof's SHA check cannot pass. Not lag (a): 65+ minutes with zero movement and no deployment in flight. Not a build/deploy failure (c): nothing failed; the undeployed commit's tree is **byte-identical** to the deployed parent's tree, so production is already running exactly main's code — only the SHA label differs.

## 5W1H

- **Who:** Ray set `STORYENGINE_PRODUCTION_ORIGIN` and dispatched the signal; the proof ran as runs 48481089958 (signal) / 48481116256 (proof); Railway (railway-app[bot]) is the deployment provider; executor: this read-only lane.
- **What:** The origin-authority step passed for the first time ever; the proof then failed at "Verify deployed Railway release and persistence witness" — 12 polls, "health release SHA mismatch": production reports `1a63be3b…`, proof requires `2155eb13…`.
- **Where:** `jussray/StoryEngine` — `.github/workflows/story-engine-production-proof.yml` verify job; live runtime at `https://storyengine.jussco.company` (= `https://story-engine-production-1e6b.up.railway.app`).
- **When:** #198 landed 2026-12-10T04:39:24Z (23:39 EST); proof dispatched ~05:40Z (00:40 EST); witnesses taken 05:41Z and 05:46:13Z.
- **Why:** The #198 merge push reached GitHub 58 seconds after its parent's push, while that parent's Railway deployment was still in progress; Railway created deployments for every earlier head in the merge burst but never created one for the final head. The runtime identity is Railway's per-deployment git SHA, so without a deployment of `2155eb13` the identity can never converge to it, no matter how long anyone waits.
- **How (diagnosis):** Deployments API filtered by SHA, compare API for ancestry/tree identity, live `/runtime-identity` witnesses on both origins minutes apart, and the identity source (`story-engine/lib/runtimeIdentity.js`) read at the exact head.

## REALITY

### 1. What production serves right now (VERIFIED, two witnesses)

- Witness 1 (~05:41Z) and witness 2 (05:46:13Z), on **both** `https://storyengine.jussco.company/runtime-identity` and `https://story-engine-production-1e6b.up.railway.app/runtime-identity`: HTTP 200, identical bodies —
  - `release_sha: 1a63be3bdd43f2389bba453b35744bc619364c9a`
  - `release_sha_source: railway-git`, `runtime_mode: production`, `state_backend: sqlite`
  - `persistence_witness: 55c1f977-9b6a-417c-b6a3-54a3f7c93328`
  - `started_at: 2026-12-10T05:39:09.179Z`
- Identical across both origins and across both reads, same process start time: **stuck, not converging.** Production is one commit behind main.
- `1a63be3b` is the direct parent of `2155eb13`: "test(playwright): exercise workspace artifact catalog and evidence labels" (committed 04:38:26Z). It was main's head for 58 seconds before #198 landed on top of it.
- Oddity, noted without weight on the verdict: the serving process booted at 05:39:09Z, ~59 minutes after deployment 8431269719's success status (04:39:45Z) and ~1 minute before the proof dispatch. Same SHA, same persistence witness. INFERRED: a restart or late activation of the same deployment; cause UNKNOWN from public data.

### 2. Deployment records (VERIFIED, Deployments API)

- **For `2155eb13`: none.** `GET /deployments?sha=2155eb138c…` returns **0 records** across all environments, re-checked at ~05:44Z. No deployment was created, so nothing is queued or in flight for the current head.
- **For `1a63be3b`:** deployment **8431269719** (env "StoryEngine / production"), created 2026-12-10T04:38:32Z; statuses `in_progress` 04:38:33Z → `success` 04:39:45Z. This is the deployment the provider "reported successful" to the proof — successful, but for the parent commit.
- **For `4f90480a`:** deployment 8430062898 from the prior diagnosis (success 03:23:31Z) — superseded during the merge wave.
- The merge wave context (VERIFIED): between 03:44Z and 04:39Z roughly 70 commits landed on main (PRs #192, #193, #196, #198 and a backlog of older carriers). Railway created production deployments for successive heads throughout the burst — `64e82e36` (#192, 04:24:18Z), `a7fb0478` (#196, 04:24:54Z), `80155a9d` (04:25:25Z), `fc3134ae` (04:26:24Z), `1a63be3b` (04:38:32Z) — and then **none for the final head** `2155eb13` (pushed 04:39:24Z, i.e. 52 s after the `1a63be3b` deployment was created and 21 s before it reported success).

### 3. What #198 changed, and how the SHA gets into the runtime (VERIFIED)

- Compare `4f90480a...2155eb13`: 70 commits ahead, 0 behind (the whole merge wave, not #198 alone).
- Compare `1a63be3b...2155eb13`: ahead by exactly 1 (the #198 commit), **files changed: 0**. The #198 "rebase" commit's tree is byte-identical to its parent's — the SQLite process-restart proof content (`story-engine/test/persistenceRestart.test.js`) had already reached main via #192 (`64e82e36`), so the rebase onto current main produced an empty diff. **The app build output for `2155eb13` is identical to what is already running.**
- Identity mechanics (VERIFIED from source at `2155eb13`, `story-engine/lib/runtimeIdentity.js`, copies saved beside this report): `/runtime-identity`'s `release_sha` is `RAILWAY_GIT_COMMIT_SHA` — the env var Railway injects for the commit it deployed — snapshotted once at process start (`runtimeIdentitySnapshot()` in `server.js`, frozen object), with `L99_RELEASE_SHA` as fallback (live witness reports source `railway-git`, so the Railway value governs). It is **not** a committed file and **not** derived from the tree. Consequence: even a zero-file merge changes the expected SHA, and only a Railway deployment of that exact commit can make production report it.
- Trigger mechanics: **no `railway.toml` / `railway.json` exists** in the repo root or `story-engine/` (VERIFIED by tree listing at `2155eb13`; the app ships a `Dockerfile`). Deployment configuration is therefore Railway-dashboard-side, and the trigger is behaviorally VERIFIED as **push to `main`** via Railway's GitHub integration — every successive main head in the burst got a production deployment within seconds of its push (PR branches get separate `StoryEngine-pr-*` environments, not production).

### 4. Why the trigger was missed (INFERRED; exact provider-internal reason UNKNOWN)

The `2155eb13` push arrived while the `1a63be3b` deployment was still in progress (created 04:38:32Z, success 04:39:45Z; push at 04:39:24Z). Railway's integration had created a deployment for every prior push in the burst, including pushes seconds apart earlier — but for this final push no deployment record exists at all, then or since. The pattern is consistent with the integration dropping/coalescing a push that landed during an in-flight deployment. Public data cannot see Railway's internal queue, so the specific mechanism is UNKNOWN; what is VERIFIED is the absence: no record, no status, no later catch-up deployment in 65+ minutes.

## VERDICT

- **(b) Missed trigger — VERIFIED as to the fact** (no deployment for `2155eb13` exists; production runs the parent), **INFERRED as to the provider-internal cause** (push during an in-flight deployment).
- **Not (a) lag:** the identity is bound to a deployment event, not to time; with no deployment created or in flight, waiting cannot converge it. The proof's 12 polls and this lane's two witnesses 5 minutes apart (65 minutes after the merge) show a flat line.
- **Not (c) build/deploy failure:** there is no failed deployment for `2155eb13` — there is no deployment at all — and its tree is identical to the tree already built and running successfully, so a build failure on redeploy is implausible.
- The gate is again working as designed: it refused to bless a head production never deployed. Production is healthy and running exactly main's code; it is formally one SHA behind and NOT VERIFIED for `2155eb13`.

## NEXT GATE

Exact next action for the (b) verdict (founder/provider-side; this lane took none of them):

1. **Trigger the missing deployment** — in the Railway dashboard, production service → deploy the latest commit (`2155eb13`) / redeploy. (Any new push to `main` would also re-fire the integration, but a dashboard deploy of the exact head is the direct route and adds no noise commit.)
2. **Re-run one qualifying proof cycle** for `release_sha=2155eb138c87375ae5e3b62791bf15e049ed4bd5` — the deployment-status event chain from step 1, or Ray's owner-gated **StoryEngine Production Signal** dispatch with that SHA.
3. Expected result: `/runtime-identity` reports `2155eb13…` (same code, new label) and the verify step passes; the persistence witness should remain `55c1f977…` across the redeploy — if it changes, that is a separate, real finding.

Standing hazard this exposes: **any future empty-diff or test-only merge recreates this exact mismatch** — the proof binds to the commit SHA, not the tree, so every merge to `main`, however small, needs its Railway deployment to actually fire before the proof can pass. If pushes during the burst pattern recur, expect the last head of a burst to be the one at risk.

## PROOF

- Live witnesses: `/runtime-identity` on both origins at ~05:41Z and 05:46:13Z — identical, `release_sha=1a63be3b…`, `started_at` unchanged.
- Deployments API: `?sha=2155eb13…` → 0 records (twice); `?sha=1a63be3b…` → 8431269719; statuses for 8431269719 (in_progress 04:38:33Z, success 04:39:45Z); production deployment list across the burst (64e82e36, a7fb0478, 80155a9d, fc3134ae, 1a63be3b — none after 04:38:32Z).
- Compare API: `4f90480a...2155eb13` (70 commits, file list incl. `persistenceRestart.test.js` added within the wave); `1a63be3b...2155eb13` (ahead 1, **0 files**).
- Branch API: main head = `2155eb138c…`, committer date 04:39:24Z; commit API for `1a63be3b` (committer date 04:38:26Z, parent relationship via compare).
- Source at exact head: `story-engine/lib/runtimeIdentity.js` (`RAILWAY_GIT_COMMIT_SHA` → `release_sha`, `railway-git` source), `story-engine/server.js` (snapshot at boot, `/runtime-identity` handler), `.github/workflows/story-engine-production-proof.yml` (verify step, line 400), tree listings (no railway config; `Dockerfile` present). Copies saved in this folder (`runtimeIdentity.js`, `server.js`, `proof.yml`).

## ROLLBACK

Nothing was changed; nothing to roll back. This report and fetched source copies live under `~/workspace/storyengine-convergence-20261210/`.
