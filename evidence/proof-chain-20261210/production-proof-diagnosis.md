# StoryEngine Production Proof — run 48464400319 failure diagnosis (2026-12-09, read-only)

Repository: `jussray/StoryEngine`, branch `main`, head `4f90480aa8e53ab9715443d3c1f8ba8c8ed3fd8f`.
Method: public GitHub REST via curl (compare, runs, jobs, deployments, statuses, check-run annotations) + live HTTP witnesses. No connector calls, no GitHub writes, no dispatch, no code edits.
Prior diagnosis: `~/workspace/storyengine-fix-20261209/REPORT.md` (run 48378015439, head db6d3e45).

## Verdict (one line)

**Gate working as designed (class a).** Production is healthy and already serving the new head — the proof refused to bless it because the GitHub `production` environment's independent origin binding (`STORYENGINE_PRODUCTION_ORIGIN`) is missing or does not equal the source-bound origin `https://storyengine.jussco.company`. Not a production defect (not b), not flaky (not c). The fix is one founder environment setting, not code.

## 5W1H

- **Who:** Ray merged PR #135 (merge commit authored by Juss via GitHub); Railway (railway-app[bot]) deployed and triggered every run in the chain; executor: this read-only lane.
- **What:** Production Proof run 48464400319 failed at step "Validate independent production origin authority" (job "Verify exact StoryEngine production runtime"), verdict job "Report production verdict" failed downstream.
- **Where:** `jussray/StoryEngine` — `.github/workflows/story-engine-production-proof.yml` step 4 of the verify job; the check itself is `evaluateProductionOriginAuthority()` in `story-engine/deployment/providerAuthority.js`, cross-checking `story-engine/config/domain-authority.json` against the GitHub `production` environment var/secret `STORYENGINE_PRODUCTION_ORIGIN`.
- **When:** Merge 2026-12-10T03:23:06Z (22:23:06 EST); failing step executed 03:27:19–03:27:20Z (22:27 EST); live witness taken 03:35:20Z (22:35 EST).
- **Why:** The environment-side half of a two-source cross-check did not agree with the source-side half (or is absent). Everything else in the chain — deployment, signal freshness, ancestry — passed.
- **How (diagnosis):** Public REST + live fetches only; the check is deterministic and offline, so its logic was read directly from the exact head's source.

## REALITY

### 1. What moved main db6d3e45 → 4f90480a (VERIFIED)

- `4f90480a` is a true merge commit (parents `db6d3e452a5c` + `39698fb43fd8`), authored by Juss, committed via GitHub at 2026-12-10T03:23:06Z: "front door: rebuild hero card to match approved reference (draft, Playwright pending) (#135)". **This is PR #135 landing** — the same front-door PR the prior diagnosis found conflicted; Ray reconciled it by hand (33cc49fd "Reconcile StoryEngine #135 without reverting account entry", 39698fb4 "Reconcile PR #135 with current authenticated creator layout", 2026-12-10T00:15:19Z) and merged it.
- Compare db6d3e45...4f90480a: 7 commits (the #135 branch's four October commits + two reconciles + the merge), net diff **3 files only**:
  - `story-engine/public/front_door.html` (+12/−0)
  - `story-engine/test/frontDoorBrand.test.js` (+12/−0)
  - `story-engine/e2e/front_door_layout.spec.js` (+3/−0)
- **Nothing** in the merge touches the proof workflow, deployment config, provider authority, or domain authority. `story-engine/config/domain-authority.json` is byte-identical on both heads (VERIFIED by raw fetch at both SHAs): `productionOrigin = https://storyengine.jussco.company`, `runtimeOrigin = https://story-engine-production-1e6b.up.railway.app`.

### 2. What the failing step checks and what it observed (VERIFIED logic; one UNKNOWN below)

- The step is offline and deterministic. It reads the env value `STORYENGINE_PRODUCTION_ORIGIN` from the GitHub `production` environment (workflow: `vars.STORYENGINE_PRODUCTION_ORIGIN || secrets.STORYENGINE_PRODUCTION_ORIGIN`):
  - If the value is empty → step fails with reason `missing-independent-origin-authority`.
  - Else it runs `evaluateProductionOriginAuthority(loadDomainAuthority(), authorizedOrigin)`: the source-bound origin must be a canonical HTTPS origin, the environment value must be a canonical HTTPS origin, and **the two must be exactly equal** — otherwise reason `production-origin-authority-rejected` with the specific sub-reasons.
- The source side is provably clean: `productionOrigin` is bound and canonical (`https://storyengine.jussco.company`). Therefore the rejection necessarily came from the **environment side**: the `production` environment's `STORYENGINE_PRODUCTION_ORIGIN` is either unset, non-canonical (e.g. has a path/trailing slash/non-HTTPS), or set to a different origin (e.g. the Railway runtime origin instead of the canonical front-door origin).
- **UNKNOWN:** which of those sub-cases fired. The step writes the exact reason into `production-proof-blocked.json`, uploaded in the run's "production proof receipts" artifact (step 14 succeeded), but artifact download and job logs require authentication; public check-run annotations carry only "Process completed with exit code 1." The fix is identical for every sub-case (below).
- Run anatomy (VERIFIED from jobs API): authorize job **succeeded** — "Validate signal against GitHub authority and current main" passed 03:26:51–52Z. Deployment-status age at validation was ~3.5 minutes (status posted 03:23:31Z), well inside the 30-minute freshness window that killed the earlier run. Verify job: steps 1–3 succeeded (checkout, ancestry revalidation, exact-release checkout), step 4 failed in ~1 second (consistent with an offline config check, not a network probe), steps 5–13 skipped, receipts uploaded. Verdict job failed by design ("Production verdict: FAILED (runtime proof)").

### 3. The 22:25 "success" explained — the anomaly dissolves (VERIFIED)

- Two deployment-status events fired two signal runs: 48463958328 (03:23:15Z, carrying `in_progress`) and 48463998067 (03:23:33Z, carrying `success`). Each triggered a proof run:
  - **22:25 EST run 48464260875** consumed the `in_progress` signal → signal did not qualify → verify job **skipped**, verdict job named **"Production verdict: NOT VERIFIED (no qualifying signal)"**, run conclusion "success". It never executed the origin-authority step. It is a clean no-op, exactly the pattern the prior diagnosis documented for db6d3e45.
  - **22:26 EST run 48464400319** consumed the `success` signal → authorize passed → verify job executed for real → step 4 rejected the environment origin binding.
- So there is no pass-then-fail of the same check. The two runs are two different depths of the same pipeline, one minute apart. **Not flaky (not c).**
- Wider pattern (VERIFIED across all sampled runs): every "success" Production Proof run on record — 48464260875, both 19:28/19:47 EST "clear" runs on db6d3e45 (48440064461, 48442905246), and four runs on 63d06794 — has verdict "NOT VERIFIED (no qualifying signal)" with the verify job skipped. Every run that did qualify before tonight died at the authorize step on signal staleness. **Run 48464400319 is the first run in the sampled record to reach the verify job at all** — so there is no "it used to pass" baseline; this environment binding has likely never been satisfied since the step was introduced (INFERRED from the sampled runs, not an exhaustive scan of all 355 proof runs).

### 4. What production serves right now (VERIFIED, live witness 2026-12-10T03:35:20Z)

- `GET https://storyengine.jussco.company/runtime-identity` → HTTP 200, `release_sha: 4f90480aa8e53ab9715443d3c1f8ba8c8ed3fd8f`, `release_sha_source: railway-git`, `runtime_mode: production`, `state_backend: sqlite`, persistence witness present.
- `GET https://story-engine-production-1e6b.up.railway.app/runtime-identity` → HTTP 200, **identical body** (same release SHA, same persistence witness) — the canonical origin and the Railway runtime origin are the same deployment.
- Root pages on both origins → HTTP 200 with the StoryEngine front door.
- GitHub Deployments API agrees: deployment 8430062898 (env "StoryEngine / production", sha 4f90480a) — Railway posted `in_progress` 03:23:13Z and `success` 03:23:31Z, 18 seconds later. **No deploy lag**: production was serving the new head ~4 minutes before the proof ran, and still is.
- Therefore **not (b)**: no production/origin defect exists. Production serves exactly `4f90480a` on both origins.

## FIX

No repo-side code fix exists or is warranted — the source side of the cross-check already binds the correct origin, and the gate's refusal is the designed behavior when the independent (environment) source disagrees or is absent. Weakening the step (e.g. falling back to the source value alone) would destroy the independence the gate exists to provide.

**Founder/external step (exact):**
1. GitHub → `jussray/StoryEngine` → Settings → Environments → `production` → set variable (or secret) **`STORYENGINE_PRODUCTION_ORIGIN`** to exactly:
   `https://storyengine.jussco.company`
   (canonical HTTPS origin — no path, no trailing slash, not the Railway `*.up.railway.app` URL).
2. Then one fresh qualifying proof cycle for head `4f90480a`: either the next Railway deployment-status event chain, or Ray's owner-gated manual dispatch of **StoryEngine Production Signal** with `release_sha=4f90480aa8e53ab9715443d3c1f8ba8c8ed3fd8f` (founder-gated by design, per the prior diagnosis — not routed around by this lane; nothing was dispatched).

After step 1, the next qualifying run's verify job should pass step 4 and proceed to the provider-authority, Railway-release/persistence, and browser-proof steps — those later steps have never executed in the sampled record either, so a further named failure there would be new information, not a contradiction of this diagnosis.

**Staged note for the watch (no change made by this lane):** Production Proof "success" runs whose verdict is "NOT VERIFIED (no qualifying signal)" are no-ops, not verifications. The 19:47 EST clear of the earlier failure was recorded on two such no-op runs — run-conclusion green, but production unverified. The watch's watermark semantics may want a note distinguishing "cleared (verified)" from "green (no qualifying signal)"; that is a watch-owner decision, flagged here only.

## PROOF

- Compare API db6d3e45...4f90480a (7 commits, 3 files) + commit endpoint for 4f90480a (merge parents db6d3e45 + 39698fb4).
- Jobs API for runs 48464400319 (authorize success; verify step 4 failure 03:27:19–20Z; verdict failure), 48464260875, 48442905246, 48440064461, 48215528967, 48211743938, 48211717835, 48211603569, 48211598523, 48211582662 (all no-op successes, verify skipped).
- Deployments API: deployment 8430062898 + statuses (in_progress 03:23:13Z, success 03:23:31Z, creator railway-app[bot]).
- Workflow + `providerAuthority.js` + `domain-authority.json` fetched raw at exact head 4f90480a (and domain-authority.json also at db6d3e45 — identical); local copies in this folder (`proof.yml`, `providerAuthority.js`).
- Live witnesses: `/runtime-identity` and `/` on both production origins, 03:35:20–22Z, HTTP 200, `release_sha=4f90480a…` on both.
- Check-run annotations for 148872695362 / 148872904984 (confirm no richer public error text exists).

## RISK

- StoryEngine production runtime for 4f90480a is **live and correct but formally NOT VERIFIED** by the gate until the environment binding is set and one qualifying proof run completes. Same was true of db6d3e45 — it was never verified either; its "clear" was a no-op green.
- Until the variable is set, every future qualifying signal will re-fail at this same step — a standing, correctly-named red, not new damage.
- If the environment value turns out to be set to the Railway runtime origin (a plausible sub-case), note the design intent in `domain-authority.json` promotion requirements: "keep the stateful runtime origin separate from the edge/front-door origin" — the canonical origin is the required value.

## ROLLBACK

Nothing was changed; nothing to roll back. This report and the fetched source copies live under `~/workspace/storyengine-proof-diag-20261209/`.

## NEXT GATE

Founder: set `STORYENGINE_PRODUCTION_ORIGIN=https://storyengine.jussco.company` in the `production` environment, then dispatch StoryEngine Production Signal for `4f90480aa8e53ab9715443d3c1f8ba8c8ed3fd8f` (or let the next deployment event chain run). First qualifying run after the fix either verifies production end-to-end or surfaces the next never-yet-executed step's verdict.
