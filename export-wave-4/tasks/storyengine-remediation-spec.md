# StoryEngine — Auth/Tenancy Remediation Spec (CHIEF-Q2-005)

## COVER — FOUNDER + SUPABASE VERIFICATION GATE

**FOUNDER + SUPABASE VERIFICATION GATE — no fix lands from this spec without it.**

- This document is a **spec only**. No code was changed, pushed, merged, or deployed in its production. Production stays **HOLD**.
- Every step below requires founder approval before implementation. Steps marked **[GATE]** additionally require founder-held Supabase project access (dashboard/SQL editor) and live verification inside that project; they cannot be executed or verified from the repo.
- Target: jussray/StoryEngine @ `0da47b918daeae3eac7b4b6bdc0f1d3fa849b876`. If the head has moved when a fix is authorized, re-drill the cited files at the new head first — line-level citations in the companion note (`storyengine.md`) are bound to this SHA.
- House rules honored (repo `AGENTS.md` / `GLOBAL_AI.md` at this head): preserve tenant and workspace isolation; never weaken auth, page guards, revocation, or promotion gates to make a check pass; a fix ships with its recurrence guard (test/gate) or it is unfinished.
- Value discipline: this spec names credential **classes and env-var names only** — never values.

**Step tags:** `[REPO]` = repo-side code change · `[GATE]` = requires founder-held Supabase/deployment access · `[REPO+GATE]` = both.

---

## STEP 0 — Verify the live state before touching code [GATE]

Do first; several failure points (F7, F8, F9, and the blast radii of F1/F5) are sized by live state that code cannot show.

0.1 **Railway env readback (names/classes only, no values copied into any document):** confirm whether `ALLOW_LEGACY_API_KEY` / `API_KEY` are set; enumerate the `L99_API_KEYS_JSON` registry by actor/tenant/role/`workspace_ids` **shape** (count wildcard entries, count administrator entries, flag any entry missing `workspace_ids` — see Step 4); confirm `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY` / `STORYENGINE_SUPABASE_PROJECT_REF` presence and that the URL matches the ref-pinned origin pattern enforced by `lib/supabaseCompanionTransport.js`.
0.2 **Production SQLite census (read-only queries against a snapshot/copy, never the live file in place):** count `stories WHERE tenant_id IS NULL`; list distinct satellite-table `workspace_id`s with no `stories` anchor (F5 radius); list `workspace_memberships` rows by role (F1 radius).
0.3 **Supabase project verification [GATE]:** in the founder's Supabase project, read back (SQL editor): which of `stories`, `workspace_memberships`, `outlines`, `chapters`, `story_artifacts`, `companion_requests` exist in `public`; for each, `relrowsecurity` / `relforcerowsecurity` from `pg_class`, all policies from `pg_policies`, and all grants from `information_schema.role_table_grants`. Record the result as evidence; do not change anything in this step.
0.4 **Entry-point verification:** determine whether the Railway origin answers direct requests (bypassing the Cloudflare front door) and whether the Vercel front door is live. This sizes F6.

**Verification for Step 0:** a signed-off census note attached to the fix PR(s); every later step cites it. No fix PR opens before Step 0 completes.

---

## STEP 1 — Role floor for workspace mutations (fixes F1) [REPO]

**Change (smallest correct):**
1. In `story-engine/lib/securityContext.js`, extend `requireWorkspaceAccess(req, res, workspaceId, { minRole })` — or add a sibling `requireWorkspaceMutation(req, res, workspaceId)` — so workspace authorization for non-GET requests also requires: (a) the identity's role ≥ creator, **and** (b) where access rests on a membership row, that row's `role` ≥ creator. `workspaceMembershipAllows` must select the membership `role`, not mere existence.
2. Apply the mutation variant at every currently ungated mutating handler identified in F1 (`routes/chapters.js`, `routes/chapterMaintenance.js`, `routes/outline.js`, `routes/memory.js` entity writes, `routes/story.js` PUT, `routes/creativeProfile.js`, `routes/blueprint.js`, `routes/ipGrowth.js`, `routes/ipSeed.js`, `routes/studio.js`, `routes/videoEngine.js`, `routes/imageEngine.js`, `routes/decision.js`, `routes/releaseGate.js`, `routes/releaseAttempts.js`, `routes/recovery.js`). GET/read routes keep the existing check unchanged.
3. `POST /api/release/authorize/:workspace_id` (`routes/releaseGate.js`) additionally requires `release_manager` — release authorization is a promotion gate, not a creator action (GLOBAL_AI.md gate discipline).

**Verification:** extend `story-engine/test/tenantHttpBoundary.test.js` with a viewer-identity denial matrix over **every** mutating route (the test's fake-DB pattern already proves denial-before-data-access); the existing creator flows and the Playwright creator suite must stay green on the exact head. Guard: the matrix test enumerates routes from the router registrations so a future ungated mutation fails CI.

## STEP 2 — Global-scope gate for cross-tenant aggregates (fixes F2) [REPO]

**Change:** in `routes/controlRoom.js` (overview, run-summaries ×2, stream), `routes/performance.js` (overview, stream), and `routes/revenue.js` (overview), replace `requireRole('administrator')` with `requireGlobalAdministrator` from `lib/securityContext.js` — the pattern already used by `routes/missionControl.js`, `routes/ooda.js`, `routes/eventRetention.js`. No other behavior changes; the cross-tenant nature of these surfaces is by design for the founder operator, so the fix is scope, not removal.

**Verification:** add the seven routes to the scoped-administrator denial set in `tenantHttpBoundary.test.js` (expect `global_workspace_forbidden`); confirm a wildcard administrator still receives 200. Guard: same test, permanently.

## STEP 3 — Anchor tenancy for every workspace ID (fixes F5) [REPO]

**Change:**
1. In `assertWorkspaceAccess` (`lib/securityContext.js`), remove the cross-tenant fallthrough: when a `workspace_id` has no `stories` anchor and no membership for the caller, deny — regardless of wildcard/role — **except** through the existing creation path (`canCreateWorkspace` + `Story.create`, which stamps tenant/actor and membership atomically). Satellite-first flows that legitimately precede a story row must create the anchor row (tenant-stamped, minimal) in the same transaction as their first write.
2. Backfill decision (from Step 0.2 census): `stories` rows with `tenant_id IS NULL` get an explicit founder-confirmed tenant assignment or are quarantined read-only; do not silently treat membership as ownership in the new code path.

**Verification:** new unit tests in `test/securityContext.test.js` style: foreign-tenant wildcard admin denied on an unanchored ID; same-tenant creator denied on an unanchored ID without creation authority; anchored flows unchanged. Playwright creator persistence suite green. Guard: the denial tests + a startup/CI census query test on fixture data.

## STEP 4 — Fail-closed registry parsing (fixes F4) [REPO]

**Change:** in `parseKeyRegistry` (`lib/securityContext.js`): an entry whose `workspace_ids` is missing or not an array of strings is **rejected** (entry dropped + startup error surfaced via the existing `auth_registry_invalid` 503 path), never defaulted to `['*']`. An explicit empty array stays legal (membership-authority identities, e2e tenant-creator pattern). In `lib/workspaceCreationAuthority.js`, keep empty-scope creation permission only when the identity has at least one membership or is tenant-founder-scoped — document the decision in code; do not change behavior for the existing e2e identity shapes.

**Verification:** `test/securityContext.test.js` cases: missing-`workspace_ids` entry → registry invalid; explicit `['*']` unchanged; explicit `[]` unchanged. Startup with the `.env.example` shape (which sets `workspace_ids` explicitly) unaffected.

## STEP 5 — Failed-auth throttling at the origin (fixes F6) [REPO]

**Change:** add a bounded, per-IP + per-credential-fingerprint failure counter in `lib/securityContext.js` (or a small new `lib/authThrottle.js`) consulted by `requireAuth` / `routes/authSession.js`: after a small threshold of consecutive failures inside a short window, return 429 with `Retry-After`; successful auth resets the counter. In-memory is acceptable at this scale (single-container runtime per `deployment/runtime-contract.json`); store no credential material — fingerprint hashes only, reusing `credentialFingerprint()`.

**Verification:** unit test: N failed exchanges → 429; success before threshold resets; legitimate Playwright sign-in flows unaffected. If Step 0.4 shows the origin is directly reachable, this step is a launch blocker, not a hardening nicety.

## STEP 6 — Retire the legacy-key escape hatch (fixes F7) [REPO+GATE]

**Change:**
1. [GATE] Founder confirms on the live Railway service (Step 0.1) that `ALLOW_LEGACY_API_KEY` is unset/false and `API_KEY` is unset; if either is set, remove them at the deployment layer first and confirm `securitySnapshot().legacy_api_key_enabled === false` via an authenticated snapshot read.
2. [REPO] In `legacyIdentity()` / `scopedCredentialStillAuthorizes()` (`lib/securityContext.js`), make legacy-derived sessions subject to the same live-credential revalidation as scoped sessions (a removed/rotated legacy key kills its sessions), and add a deprecation path: a follow-up change (separate founder approval) deletes the legacy branch entirely once Step 6.1 has held for one release cycle.

**Verification:** `test/envContract.test.js` + durable-session tests updated: legacy session revoked on credential removal; production snapshot reports legacy disabled (deployment readback, founder-attested).

## STEP 7 — Operator-adjacent reads: role-gate the assist default (fixes F10) [REPO]

**Change:** add `'GET /api/control-room/operator/assist-default'` (and the founder twin if registered) to the authorization story for control-room reads: either add the path to `ADMIN_CONTROL_ROOM_ENDPOINTS` in `lib/securityContext.js` (global-administrator) **or** — if creator clients genuinely need the default to render the first-run flow, as the comment in `routes/assistMode.js` claims — gate it at `requireRole('creator')` so viewer/service identities cannot read operator configuration. Founder picks which; the spec's recommendation is creator-floor, preserving the documented first-run need. Stateless compute endpoints (`/api/story-engine/intent`, audience-lens evaluate, `*/options`) stay authenticated-only by design and are recorded as accepted risk.

**Verification:** `tenantHttpBoundary`-style denial test for a viewer identity on the assist-default GET; creator 200.

## STEP 8 — Identity model decision: from shared keys to per-user accounts (fixes F3) [GATE — decision first, then REPO]

This is the systemic item behind the drilled 95 and the only step that is a product decision, not a patch.

8.1 **Founder decision required:** StoryEngine's public launch cannot rest on hand-distributed shared keys. The repo README already names the missing piece: *"A public account-signup/recovery layer is still a separate launch gate."* Options, in the spec's order of preference:
   - **(a) Supabase Auth as the identity provider** [GATE]: founder creates/confirms the Auth configuration in the same Supabase project verified in Step 0.3; the runtime exchanges Supabase-issued JWTs for its existing session cookie, mapping `auth.users.id` → actor, with tenant/workspace claims resolved server-side against `workspace_memberships`. The existing `securityContext` role/workspace machinery stays; the static registry is demoted to service-principal duty only (FCR controller, internal jobs).
   - **(b) Keep key-based access as a closed beta only:** if (a) is deferred, launch scope is explicitly founder-invited users, one key **per person** (never shared, never the single `['*']` administrator pattern from `.env.example` for end users), creator role, named workspace scope; the `.env.example` canonical entry is rewritten to a scoped creator example so the documented default is no longer a superkey.
8.2 Either way [REPO]: human-authority (canon) grants must bind to an identity that is a person, not a shared secret — under (a) that is the Auth user; under (b) per-person keys with `principal_type: 'human'` issued one-to-one, with a registry-shape lint (CI) that rejects duplicate `key` fingerprints across actors and rejects `administrator` + `['*']` + `human` on the same entry outside the founder's own named entry.

**Verification:** for (a): live (founder-attested) proof — signup → session → cross-tenant denial — run through the real Playwright boundary suite against the real deployment, plus Step 0.3 readback showing Auth enabled. For (b): registry-shape CI test + a founder-attested registry census (shapes only). **No public launch claim until this step closes.**

## STEP 9 — Supabase: make the project's real state match the repo's claims (fixes F8, F9) [GATE]

9.1 [GATE] Reconcile Step 0.3's readback against the repo: if the content-plane migration was never applied and Supabase remains a **candidate** (README's current position), record that as the verified state and correct any surface that implies RLS protects user content today. If the founder elects to apply it, apply **only** via the migration file as written (RLS enable+force, no client grants, service_role only) and re-run the Step 0.3 readback as proof.
9.2 [GATE] `companion_requests`: move `schemas/migrations/001_companion_requests.sql` into `supabase/migrations/` (repo-side file move is [REPO], applying it is [GATE]) **with corrections**: add `force row level security`; replace the `auth.uid()` SELECT policy with one matching the app's actual identity model (until Step 8(a) lands, the correct policy set is **none** — service-role-only, like the content plane — because the app never reads this table through the Data API); keep the service-role insert path the transport uses.
9.3 [GATE] Cutover discipline (unchanged from README, restated as gate law): Supabase does not become the content data layer until project association, migration result, credentials, data cutover, and the real runtime path are each separately proven with live evidence. A repo-side contract test (`supabaseContentPlaneContract.test.js`) is text proof only and must never be cited as live proof.

**Verification:** founder-attested SQL readbacks (Step 0.3 queries) stored as evidence after each change; the receipt for any "RLS verified" claim must cite the live readback, not the migration file.

## STEP 10 — Accepted-risk record (F11) [REPO]

No code change. Record in the repo's release-gate notes that `/runtime-identity` and `/guardrails.json` disclose the release SHA publicly **by design** (release proof), with the founder's acceptance. If acceptance is withdrawn, the fix is to serve the full identity snapshot only to authenticated operator identities and keep `/healthz` minimal — a one-route change in `server.js`, sequenced here so it never rides along silently with another step.

---

## SEQUENCE & DEPENDENCIES

```
Step 0 (live census — GATE)
  ├─→ Step 1 (role floor) ──┐
  ├─→ Step 2 (global scope) ├─→ Step 5 (throttling; blocker if 0.4 shows direct origin)
  ├─→ Step 3 (anchoring; needs 0.2 census)
  ├─→ Step 4 (registry fail-closed; needs 0.1 registry shapes)
  ├─→ Step 6 (legacy retirement; needs 0.1)
  ├─→ Step 7 (assist-default gate)
  ├─→ Step 9 (Supabase reconciliation — GATE; needs 0.3)
  └─→ Step 8 (identity decision — GATE; launch-blocking; 9.2 policy shape depends on 8's outcome)
Step 10 (accepted-risk record) — any time, founder sign-off only.
```

Steps 1, 2, 4, 7 are independent repo-side patches and may land in parallel PRs once Step 0 completes; merges stay serial per repo practice and at the full bar (exact-head green, skipped ≠ proven). Steps 3 and 5 follow in a second wave. Step 8 gates any public-launch claim. Step 9 gates any "Supabase/RLS" claim.

## WHAT THIS SPEC DOES NOT DO

- It does not authorize any change, merge, deploy, or Supabase project mutation.
- It does not rate the live deployment: every live-state item is Step 0 work behind the founder gate.
- It does not touch the Stripe webhook's external-authority design, the canon human-authority grant machinery, or the page guard — all verified sound at this head (see companion note §5, "Checked and NOT found vulnerable").
