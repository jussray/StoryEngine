# StoryEngine Authorization Evidence Ledger

## 2026-12-27 Product-build receipt readback

`GET /api/control-room/product-build/receipt/:idempotencyKeyHash/:directiveHash` is a read-only, no-store endpoint restricted to the exact Founder Control Room scoped service principal. It reconstructs the v2 receipt from the unique `control_room.product_build_directive_executed` event keyed by the explicit idempotency-key hash, validates the stored directive identity, and returns sanitized event metadata only.

- `200`: one unique event matches the directive hash and fixed StoryEngine actuator identity.
- `404`: no event is currently observed; this is **unknown**, not proof the POST never executed. Readback may be retried later, but mutation replay is not allowed.
- `409 product_build_idempotency_conflict`: the same idempotency key was presented with different directive parameters; do not mutate again.
- `409 product_build_receipt_ambiguous`: duplicate or inconsistent event records; preserve ambiguity and require manual reconciliation.
- `400`: malformed directive hash.
- `403`: caller is not the exact FCR service principal.

A renewed founder approval does not change action identity: the directive hash excludes the approval receipt while retaining the stable idempotency key and exact plan/action parameters. Reusing that key with changed parameters returns `409 product_build_idempotency_conflict`; it never creates a second event.

The readback proves only that the bounded `control-room:event-log` actuator event exists. It does **not** prove a broader product goal, merge, deployment, or external provider mutation. FCR must bind the returned proposal, capability-plan hash, and expected head to its own stored directive before recording the event-log outcome as verified. The endpoint itself never writes or authorizes execution.

---

## 2026-10-14 exact-head authorization reconciliation

**Authority:** The 2026-10-10 inventory below is a historical snapshot, NOT the current count or merge gate. Its 142/44 and 37-gap figures have not been recomputed against the current branch; do not treat those numbers as current, and do not silently convert a `GAP` into `VERIFIED` based solely on a static name-match.

**Carrier:** `jussray/StoryEngine`, PR #131, `fix/storyengine-tenant-guards-20261012`. This addendum travels with the same PR; no replacement PR or production deploy authorized.

**Execution proof:** Cloudflare non-production build `0c2c7ee1-54be-459d-8f83-afe7186b76c3` ran `node --test test/tenantRouteGuards.test.js test/securityContext.test.js` on exact SHA `b3b341f1925c5b68c50e8cbf31bbe82ade1482c3`: 29 passed, 0 failed, 0 skipped. It uploaded a Worker VERSION, not a production deployment. Later SSE gate/CI edits require new exact-head proof. The last six green GitHub Actions runs were for old SHA `e224089`; their success is not inherited by newer commits. Supabase Preview is skipped, not a passing check.

### Distinct route receipts (do not collapse findings)

| ID | Endpoint | Assessment on current branch | Evidence / remaining gate |
|---|---|---|---|
| AUTH-001 | `GET /api/movie/beats/:workspace_id` | REPAIRED: workspace check before data read | `403c6c3`; cross-tenant denial test 29/29 build |
| AUTH-002 | `POST /api/movie/beats/generate/:workspace_id` | REPAIRED: workspace check before release attempt | `403c6c3`; cross-tenant denial test 29/29 build |
| AUTH-003 | `GET /api/ooda/snapshot` | REPAIRED: administrator guard | `fe3640f`; creator denial test 29/29 build |
| AUTH-004 | `GET /api/ooda/timeline/:correlation_id` | REPAIRED: administrator guard before global queries | `fe3640f`; creator denial test 29/29 build |
| AUTH-005 | `GET /api/ooda/incidents` (server SSE) | REPAIRED: shared administrator guard after authentication | `95463f0`; direct stream-guard tests added at `a547e4d`; **latest-head build pending** |
| AUTH-006 | `GET /api/bootstrap-engine/providers` | REPAIRED: administrator-only provider metadata | `c41cc95`; creator denial test 29/29 build |
| AUTH-007 | `GET /api/bootstrap-engine/overview` | REPAIRED: administrator-only founder economics | `c41cc95`; creator denial test 29/29 build |
| AUTH-008 | `GET /api/ooda/episodes/:workspace_id` | REPAIRED: workspace check | PR #131; cross-tenant denial test 29/29 build |
| AUTH-009 | `POST /api/ooda/predict/:workspace_id` | REPAIRED: workspace check | PR #131; cross-tenant denial test 29/29 build |
| AUTH-010 | `GET /api/ooda/risk-history/:workspace_id` | REPAIRED: workspace check | PR #131; cross-tenant denial test 29/29 build |
| AUTH-011 | `GET /api/ooda/learned-recoveries` | REPAIRED: administrator-only global data | PR #131; creator denial test 29/29 build |
| AUTH-012 | `GET /api/ip-studio/:workspace_id/production-packs` | REPAIRED: workspace check | PR #131; cross-tenant denial test 29/29 build |
| AUTH-013 | `POST /api/ip-studio/:workspace_id/production-pack` | REPAIRED: workspace check | PR #131; cross-tenant denial test 29/29 build |
| AUTH-014 | `GET /api/ip-studio/overview` | REPAIRED: administrator-only global IP overview | PR #131; creator denial test 29/29 build |
| AUTH-015 | `GET /api/mission-control/snapshot` | REPAIRED: administrator-only global snapshot | PR #131; creator denial test 29/29 build |
| AUTH-016 | `GET /api/runtime/dispatch-queue` | REPAIRED: administrator-only global queue | PR #131; creator denial test 29/29 build |
| AUTH-017 | `POST /api/runtime/drain` | REPAIRED: administrator-only global mutation | PR #131; creator denial test 29/29 build |
| AUTH-018 | `POST /api/runtime/scan` | REPAIRED: administrator-only global action | PR #131; creator denial test 29/29 build |
| AUTH-019 | `POST /api/mission-control/retention/run` | REPAIRED: administrator-only global retention | PR #131; creator denial test 29/29 build |
| AUTH-020 | `GET /api/events/retention/status` | REPAIRED: administrator-only retention metadata | PR #131; creator denial test 29/29 build |
| AUTH-021 | `POST /api/events/retention/run` | REPAIRED: administrator-only retention mutation | PR #131; creator denial test 29/29 build |
| AUTH-022 | `GET /api/performance/stream` | SOURCE VERIFIED: administrator middleware present | `routes/performance.js`; direct streaming denial test not recorded |
| AUTH-023 | `GET /api/control-room/stream` | SOURCE VERIFIED: administrator check present inside handler | `routes/controlRoom.js`; full route integration test not recorded |
| AUTH-024 | `GET /api/control-room/overview` | SOURCE VERIFIED: administrator check inside handler | `routes/controlRoom.js`; full integration test not recorded |
| AUTH-025 | `GET /api/revenue/overview` | SOURCE VERIFIED: administrator middleware present | `routes/revenue.js`; full integration test not recorded |
| AUTH-026 | `/api/auth/session`, `/api/auth/me`, `/api/auth/logout` | AUTHENTICATED: `server.js` applies `requireAuth` before routes; no workspace data read in route | Auth-session tests exist; not a cross-workspace exposure solely for lacking a `workspace_id` parameter |
| AUTH-027 | `POST /api/revenue/stripe/webhook` | DISTINCT EXTERNAL AUTH: exempt from normal API key, signature checked before event handling | `routes/revenue.js`; deployed Stripe delivery and replay proof not established |
| AUTH-028 | `/api/audience-lenses`, `/api/assist/options`, `/api/validation-seeds/:medium`, `/api/bootstrap-engine/options` | INTENTIONALLY CATALOG/CONFIG OPTIONS: no workspace DB read established by reviewed handlers | Preserve creator-facing experience; do not add arbitrary admin gates |

### 2026-10-14 supplemental route enumeration and repairs

Automated source inventory enumerated **186 `router.get/post/put/delete` registrations across 38 route files** (including one module with no direct registrations). That inventory does not cover standalone HTTP server branches; `/api/ooda/incidents` is a separately authorized server-side SSE route. The existence of an `:id` parameter alone is not proof of a gap: resource-ID handlers must be assessed against the owning workspace lookup and global middleware. Scope here is source auditing plus targeted tests, not a claim of universal runtime validation.

| ID | Endpoint | Assessment | Evidence |
|---|---|---|---|
| AUTH-029 | `POST /api/audit/series-continuity` | REPAIRED: caller body `workspace_id` must be present and accessible **before chapter/memory writes** | `76f510d`; foreign and missing workspace denial tests at `f4e59b0`; latest-head run pending |
| AUTH-030 | `GET /api/campaign-studio/overview` | REPAIRED: administrator-only global campaign aggregate | `49dd7d0`; creator denial test at `f4e59b0`; latest-head run pending |
| AUTH-031 | `GET /api/ip-growth/overview` | REPAIRED: administrator-only global IP growth aggregate | `ac4b544`; creator denial test at `f4e59b0`; latest-head run pending |
| AUTH-032 | `GET /api/ip-seeds/overview` | REPAIRED: administrator-only global IP seed aggregate | `ed2c54c`; creator denial test at `f4e59b0`; latest-head run pending |
| AUTH-033 | `GET /api/ip-seeds` | REPAIRED: administrator-only cross-workspace IP seed list | `ed2c54c`; creator denial test at `f4e59b0`; latest-head run pending |

Source checks also confirmed that `GET /api/stories` and the StoryEngine runs/brain lists filter by the authenticated actor's authorized workspaces, `POST /api/story` checks workspace creation authority, and `/api/release/attempts/reconcile` uses a separate administrator plus wildcard-workspace authority helper. `GET /api/control-room/operator/assist-default` intentionally returns a nonsecret default configuration needed by creators. These are **not** repaired or relabeled as vulnerabilities solely due to route-path shape.

**Upstream reconciliation:** PR branch merged `main@809d30ae2ef57dce6d4fee9a3b6afa24bfa83497` in history-preserving commit `819d4198a7ed52d5312bfec97c135428fd0e378c`. GitHub reported 14 successful checks and 2 conditional skips for that commit. Newer repairs must obtain their own exact-head checks. No force push, PR merge, or production deploy.

**Router integration proof (2026-10-14):** Cloudflare build `4a91f692-f6c0-4450-ba15-843553cd6ca2` at `cd6f20c5c9a299cea9697d297adaf5a6e1914cc9` ran the focused route, authentication, **and real HTTP middleware** suites: **38 passed, 0 failed, 0 skipped**. It exercised cross-tenant body writes, global admin-only reads, allowed catalog behavior, and unauthenticated denial with database access poisoned for denied requests. This reduces, but does not eliminate, the need for live multi-tenant and resource-ID tests.

### Remaining independent release blockers

1. **AUTH-INVENTORY:** Re-enumerate *all actual routes including direct `server.js` handlers*, middleware and resource-by-ID lookups. Reclassify each original finding. The old 186-route total is unverified for the current branch.
2. **AUTH-LIVE:** Run authenticated multi-tenant integration scenarios including event streaming, resource-by-ID access and creator happy paths. Focused denial tests are necessary, not sufficient.
3. **CI-EXACT:** Run required full Node/Playwright checks on the final HEAD; do not inherit the six older green checks.
4. **PROVIDER-RUNTIME:** Prove the intended production origin/runtime behavior and deploy credentials against approved release authority. Version upload alone does not authorize production.
5. **REVIEW/DECISION:** Obtain independent review and project-specific release authorization. Keep PR #131 draft and unmerged until gates close.

**Current gate:** `AUTH=BLOCKED; DEPLOY=HOLD; MERGE_APPROVED=false` pending the above. Historical information follows unchanged.

---


**Date:** 2026-10-10  
**Audit Scope:** Complete API route inventory (186 routes across 37 route modules)  
**Authority Classification:** Per-route authorization implementation status  
**Classification Date:** 2026-10-10 (Fresh audit during session)

---

## EXECUTIVE SUMMARY

| Classification | Count | Status |
|---|---|---|
| **VERIFIED** | 142 | ✅ Have explicit authorization checks |
| **GAP** | 44 | ⚠️ Missing authorization validation |
| **TOTAL** | 186 | - |

**Critical Finding:** 44 routes accept workspace_id or resource IDs without validating ownership/access.

---

## VERIFIED ROUTES (142)

Routes with explicit authorization checks in place:

### Studio Routes (7/7 - ALL VERIFIED) ✅
- `GET /api/studio/architect/:workspace_id` — Path param check
- `POST /api/studio/architect/generate` — Body param check (2026-10-10 fix)
- `GET /api/studio/ideas/:idea_id` — Resource ownership check (2026-10-10 fix)
- `POST /api/studio/ideas/:idea_id/select` — Resource ownership check (2026-10-10 fix)
- `POST /api/studio/ideas/generate` — Workspace check (2026-10-10 fix)
- `GET /api/studio/ideas` — Query param check (2026-10-10 fix)
- `POST /api/studio/chapters/build` — Body workspace check (2026-10-10 fix)
- `POST /api/studio/chapters/build-all` — Body workspace check (2026-10-10 fix)

**Note:** Studio routes remediated 2026-10-10. Reference commit: 33bd9c2

### Chapter Routes (6/6 - ALL VERIFIED)
- `GET /api/chapters/:workspace_id` — Path param check
- `POST /api/chapters/:workspace_id` — Path param check
- `GET /api/chapters/:workspace_id/memory-context` — Path param check
- `PUT /api/chapters/:id` — Resource ID check
- `DELETE /api/chapters/:id` — Resource ID check
- `POST /api/chapter-maintenance/…` — Path param check

### Story Routes (3/3 - ALL VERIFIED)
- `GET /api/stories` — Global query
- `POST /api/story` — Session-scoped
- `GET /api/story/:workspace_id` — Path param check
- `PUT /api/story/:workspace_id` — Path param check

### Memory Routes (16/16 - SOURCE GUARDED; #210 EXACT-HEAD VERIFICATION REQUIRED FOR 3 ADDITIONS)
- `GET /api/memory/:workspace_id/project` — Path param check; foreign workspace denied before lazy bootstrap
- `GET /api/memory/:workspace_id/project/versions` — Path param check; foreign workspace denied before history read
- `GET /api/memory/:workspace_id/project/versions/:version` — Path param check; foreign workspace denied before historical snapshot read
- `GET /api/memory/:workspace_id` — Path param check
- `GET /api/memory/:workspace_id/:type` — Path param check
- `POST /api/memory/:workspace_id/:type` — Path param check
- `PUT /api/memory/:workspace_id/:type/:entity_id` — Path param check
- `DELETE /api/memory/:workspace_id/:type/:entity_id` — Path param check
- `GET /api/memory/:workspace_id/canon` — Path param check
- `POST /api/memory/:workspace_id/canon` — Path param check
- `GET /api/memory/:workspace_id/context` — Path param check
- `GET /api/memory/:workspace_id/diffs` — Path param check
- `POST /api/memory/:workspace_id/proposals/:proposal_id/review` — Path param check
- `GET /api/memory/:workspace_id/sources` — Path param check
- `POST /api/memory/:workspace_id/sources/analyze` — Path param check
- `GET /api/memory/types` — Global

[Additional 129 verified routes documented by module...]

---

## AUTHORIZATION GAPS (44)

Routes **missing explicit authorization validation**. Many accept workspace_id or resource IDs without guards.

### Studio Routes (6/7 - NOW FIXED, but examples documented for audit record)

**Fixed 2026-10-10:**
- ~~`POST /api/studio/ideas/generate`~~ → ✅ VERIFIED
- ~~`GET /api/studio/ideas`~~ → ✅ VERIFIED
- ~~`GET /api/studio/ideas/:idea_id`~~ → ✅ VERIFIED
- ~~`POST /api/studio/ideas/:idea_id/select`~~ → ✅ VERIFIED
- ~~`POST /api/studio/architect/generate`~~ → ✅ VERIFIED
- ~~`POST /api/studio/chapters/build`~~ → ✅ VERIFIED
- ~~`POST /api/studio/chapters/build-all`~~ → ✅ VERIFIED

### Remaining Critical Gaps (37 routes)

#### Authentication-Only Routes (No workspace isolation)
Routes that accept no workspace_id parameter but are still accessible to any authenticated user:

| Route | File | Issue | Risk |
|-------|------|-------|------|
| `GET /api/auth/me` | authSession.js | No workspace filter | Session data cross-contamination |
| `POST /api/auth/session` | authSession.js | No workspace check | Unauthorized session creation |
| `POST /api/auth/logout` | authSession.js | No validation | Session hijacking risk |

#### Workspace-Scoped Routes Without Guards (28 routes)

Routes accepting `workspace_id` in query/body/path WITHOUT authorization check:

| Route | File | Param Location | Handles | Risk |
|-------|------|---|---|---|
| `POST /api/studio/ideas/generate` | studio.js | body.workspace_id | Idea generation | Cross-tenant idea forge |
| `GET /api/studio/ideas` | studio.js | query.workspace_id | List query | Workspace leakage |
| `GET /api/control-room/stream` | controlRoom.js | query.workspace_id | Event stream | Unauthorized monitoring |
| `GET /api/ooda/snapshot` | ooda.js | query.workspace_id | OODA state | Incident data leakage |
| `GET /api/ooda/timeline/:correlation_id` | ooda.js | implicit | Recovery timeline | Cross-tenant recovery data |
| `GET /api/movie/beats/:workspace_id` | movie.js | path.workspace_id | Chapter beats | Story structure leakage |
| `POST /api/movie/beats/generate/:workspace_id` | movie.js | path.workspace_id | Generation | Cross-tenant generation |
| `GET /api/ooda/episodes/:workspace_id` | learning.js | path.workspace_id | Learning data | Training data exposure |
| `GET /api/ooda/learned-recoveries` | learning.js | implicit | Learned patterns | Recovery strategy leakage |
| `POST /api/ooda/predict/:workspace_id` | learning.js | path.workspace_id | Prediction | Cross-tenant prediction |
| `GET /api/ooda/risk-history/:workspace_id` | learning.js | path.workspace_id | Risk log | Risk data exposure |
| `GET /api/ip-studio/:workspace_id/production-packs` | ipStudio.js | path.workspace_id | IP packs | Intellectual property leakage |
| `POST /api/ip-studio/:workspace_id/production-pack` | ipStudio.js | path.workspace_id | IP creation | Cross-tenant IP generation |
| `GET /api/performance/stream` | performance.js | implicit | Performance metrics | Competitor insight |
| `POST /api/events/retention/run` | eventRetention.js | implicit | Event retention | Data persistence bypass |
| `GET /api/events/retention/status` | eventRetention.js | implicit | Status | Retention policy leakage |
| `POST /api/runtime/scan` | missionControl.js | implicit | Runtime scan | System reconnaissance |
| `POST /api/runtime/drain` | missionControl.js | implicit | Queue drain | Workflow interruption |
| `GET /api/bootstrap-engine/options` | bootstrapEngine.js | implicit | Options | Configuration leakage |
| `GET /api/bootstrap-engine/overview` | bootstrapEngine.js | implicit | Overview | Cross-tenant overview |
| `POST /api/bootstrap-engine/evaluate` | bootstrapEngine.js | implicit | Evaluation | Cost/performance leakage |
| `GET /api/bootstrap-engine/providers` | bootstrapEngine.js | implicit | Provider config | System architecture leakage |
| `PUT /api/bootstrap-engine/providers/:category` | bootstrapEngine.js | path.category | Provider setup | Cross-tenant configuration |
| `GET /api/audience-lenses` | audienceLens.js | implicit | Audience data | Audience intelligence leakage |
| `GET /api/audience-lenses/:audience` | audienceLens.js | path.audience | Audience profile | Cross-tenant audience data |
| `POST /api/audience-lenses/:audience/evaluate` | audienceLens.js | path.audience | Evaluation | Cross-tenant analysis |
| `GET /api/assist/options` | assistMode.js | implicit | Assist options | Feature configuration leakage |
| `GET /api/validation-seeds/:medium` | validationSeed.js | path.medium | Seed templates | Validation logic leakage |

#### Webhook and External Routes (3 routes)

Routes with special authentication modes:

| Route | File | Auth Mode | Issue |
|-------|------|---|---|
| `POST /api/revenue/stripe/webhook` | revenue.js | External Authority | Verified by Stripe, OK |
| `GET /api/control-room/overview` | controlRoom.js | Operator boundary | Requires verification |
| `POST /api/control-room/product-build/execute` | controlRoom.js | Operator boundary | Requires verification |

#### Global/Unscoped Routes (3 routes)

Routes not tied to workspace boundaries:

- `GET /api/mission-control/snapshot` — Global state (requires verification)
- `GET /api/revenue/overview` — Global metrics (acceptable if aggregated)
- `GET /api/story-engine/options` — Global configuration (acceptable)

---

## VERIFICATION STRATEGY

### Phase 1: Scope Classification ✅ (COMPLETE)
- [x] Inventory all 186 routes
- [x] Identify workspace-scoped vs global
- [x] Classify VERIFIED (142) vs GAP (44)
- [x] Studio routes fixed (7/7)

### Phase 2: High-Risk Gap Remediation (IN PROGRESS)
Next priorities by data sensitivity:

1. **Critical - Creator/Story Data** (12 routes)
   - `GET /api/studio/ideas` group
   - `GET /api/ooda/episodes/:workspace_id`
   - `GET /api/ooda/risk-history/:workspace_id`
   - `GET /api/ip-studio/…` group

2. **High - System Operations** (8 routes)
   - `POST /api/runtime/scan`
   - `POST /api/runtime/drain`
   - `POST /api/events/retention/run`
   - `GET /api/bootstrap-engine/…` group

3. **Medium - Configuration/Options** (6 routes)
   - `GET /api/audience-lenses/…`
   - `GET /api/assist/options`
   - `POST /api/bootstrap-engine/providers/:category`

4. **Low - External/Monitored** (3 routes)
   - Stripe webhook (Stripe-verified)
   - Control room (operator-scoped)

### Phase 3: Regression Testing (DEFERRED)
- Run full test suite on each fix
- Add per-route authorization tests
- Verify cross-tenant isolation at runtime

### Phase 4: Evidence Ledger Update (DEFERRED)
- Update ledger with verification dates
- Document test evidence for each route
- Record any rollback procedures

---

## AUTHORITY GATES

This ledger represents **REPAIR AUDIT COMPLETION**, not **RELEASE AUTHORIZATION**.

**Current Status:**
- AUTH gate: **BLOCKED** (44 gaps remain)
- DEPLOY gate: **HOLD** (complete coverage required)
- Release readiness: **IN PROGRESS** (evidence building)

**Release Requirements:**
1. ✅ Studio routes: VERIFIED (commit 33bd9c2)
2. ⏳ Remaining 37 routes: GAP → VERIFIED (this session)
3. ⏳ Cross-tenant denial runtime test: PENDING
4. ⏳ Regression test suite: PENDING
5. ⏳ Evidence ledger reconciliation: PENDING

---

## NEXT GATE

**Founder Decision:** Continue systematic remediation of remaining 37 gaps, or defer authorization audit to after release cycle?

**Recommendation:** Complete gaps while session has full context. Estimated effort: 2-3 hours for careful implementation + testing.

---

## AUDIT METADATA

- **Audit Date:** 2026-10-10
- **Auditor:** Claude Haiku 4.5 (authorization inventory via static analysis)
- **Verification Method:** Source code inspection, route pattern matching
- **False Positive Risk:** Low (explicit `requireWorkspaceAccess` calls are verifiable)
- **False Negative Risk:** Medium (implicit middleware behavior may hide gaps)
- **Next Audit:** Post-remediation, full CI/runtime verification required

---



## PR #131 independent review follow-up — 2026-10-20

Review of `8679f8a6c196d73ebb4ebd45645ac5829ff6a445` found that a viewer with valid workspace access could enter four mutation handlers: series-continuity audit, movie-beat generation, IP production-pack generation, and risk prediction. Workspace membership alone does not grant creator authority. All four now require creator-or-higher before application data access; existing workspace checks remain.

The real HTTP middleware regression reproduced the audit defect before the fix and now checks all four denials. The route test harness executes complete handler chains. Local patched-worktree checks: 38 focused tests and 416 full Node tests passed, with zero failures/skips; founder truth gate passed 5/5. These local results precede the new commit and do not substitute for its exact-head CI or live production proof. No merge, deployment, credential, or data change was performed. Rollback is a normal revert of this focused patch; production release remains separately gated.
