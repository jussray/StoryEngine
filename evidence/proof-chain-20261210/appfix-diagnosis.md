# StoryEngine app-failure diagnosis — Production Proof run #449

- **Scope:** the two APPLICATION failures in proof run #449 (2026-12-10 01:42 EST, run 48489507335, head `8874647e115a965aafeb9f165a3affb5bfc73ea2`). The proof plumbing is fixed; both failures are app behavior. Read-only diagnosis: repo source at the exact head, public REST, live public endpoints, and two controlled local reproductions at the exact head. No writes, no PRs, no dispatch.
- **Method note:** the run's uploaded artifacts (which may hold the production response bodies) require auth and are unreachable from this seat. The production response body for Failure A is therefore **UNKNOWN**. Both root causes below were instead proven by controlled local reproduction at the exact head: same code, same request sequence, one production condition varied at a time.
- **Staging note:** StoryEngine is over the PR WIP limit. Both fixes are written here as **staged patch plans — not opened, not applied**. Land them only when the WIP gate clears or Ray names them.

---

## FAILURE A — free cinematic render POST returns 400, expected 201

Spec: `story-engine/e2e/video_engine.spec.js:219-223` — `POST /api/video-engine/jobs/<cinematicJob>/render` with `{ scene_count: 6, duration_seconds: 30, fps: 24, width: 320, height: 180 }`, expecting 201.

### REALITY

- **VERIFIED (source, exact head):** the render route is `story-engine/routes/videoEngine.js:361-379`. It calls the continuity gate (line 372), then `renderStoryVideoExport` (line 373), and maps thrown errors in its catch (line 376): `FFMPEG_UNAVAILABLE` → 503, "not found" → 404, "must pass Playwright validation" or `SHOT_CONTINUITY_CONTRACT_BLOCKED` → 409, **everything else → 400**.
- **VERIFIED (source):** every throw inside `renderStoryVideoExport` (`story-engine/lib/videoExport.js:319-460`), checked against the spec's job and payload:
  - Job not found → 404-mapped. Eliminated (job existed; earlier calls on it returned 201/200).
  - `job.status !== 'validated'` (line 323) → message maps to **409**, not 400 — and validation passed earlier in the same test. Eliminated twice over.
  - Non-zero provider cost (lines 325-327) → 400. Eliminated: job rows are inserted with `estimated_cost_usd`/`actual_cost_usd` hard-set to 0 (`story-engine/lib/videoEngine.js:342`), and the in-run validation's `zero_provider_cost` structural check passed.
  - `duration_seconds % scene_count !== 0` (lines 339-341) → 400. Eliminated arithmetically: 30 % 6 = 0.
  - No shots in blueprint (`normalizedScenes`, line 145) → 400. Eliminated: the cinematic blueprint has 2 shots.
  - Continuity gate (route line 372): a blocked contract throws code `SHOT_CONTINUITY_CONTRACT_BLOCKED` → **409**; its plain errors fire only on missing shots/commands. Eliminated (2 commanded shots; would be 409 anyway).
  - ffmpeg missing → code `FFMPEG_UNAVAILABLE` → **503**. Eliminated by the observed 400 itself.
  - ffmpeg encode failure (line ~395) or ffprobe verification failure (lines 76-110) → 400. Both execute on the temp file **before** the rename step, and the identical encode+probe pass locally at the exact head (below). Not production-topology-dependent. Ranked below the root cause; see the fallback evidence path in the proof plan.
  - **`renameSync(tempOutput, finalPath)` (line 399) → plain filesystem error → 400.** The render is written to a temp dir under the OS temp dir (`mkdtempSync(join(tmpdir(), 'l99-video-export-'))`, line 356), while `finalPath` lives under `outputDirectory()` (lines 54-56) = `L99_VIDEO_OUTPUT_DIR` when set.
- **VERIFIED (source):** the production image pins that output dir to a different filesystem than `/tmp`: `story-engine/Dockerfile:8` sets `L99_VIDEO_OUTPUT_DIR=/data/video-exports` (and line 7 sets `L99_DB_PATH=/data/l99.db` — `/data` is the app's persistent store).
- **INFERRED (production topology, strong):** on Railway, `/data` is a mounted persistent volume — a separate filesystem from the container's `/tmp`. POSIX `rename(2)` across filesystems fails with `EXDEV`. Everything else in the flow (auth, validation, job state, encode, probe) is filesystem-independent and demonstrably passed in the same run or the local twin.
- **VERIFIED (controlled reproduction at the exact head):** running the spec's exact request sequence against a local server at `8874647e` —
  - with the video output dir on the **same** filesystem as the temp dir: story 201, chapter 201, job 201, shot-plan edit 200, validate 200/`validated`, **render 201, status `complete`** — the app logic and the spec contract agree; there is no spec-vs-app drift.
  - with the output dir on a **different** filesystem than the temp dir (temp on `/tmp`, output on `/dev/shm`, different `st_dev`): every prior step identical, and the render returns **400** with body `{"error":"EXDEV: cross-device link not permitted, rename '/tmp/l99-video-export-…/render.mp4' -> '<output dir>/video_export_….mp4'","code":"EXDEV","failures":[]}` — the exact production status, from the exact production code path.
- **UNKNOWN:** the verbatim production response body (artifacts auth-gated, see method note). The failed export's row in the production DB (`story_video_exports.receipt_json`) and the `video.export.failed` event both record the exact error text; reading them back is a founder-side confirmation, not a prerequisite for the fix.

### ROOT CAUSE

**VERIFIED mechanism / INFERRED production trigger:** `renderStoryVideoExport` renders to a file in the OS temp directory and then `renameSync`s it into `L99_VIDEO_OUTPUT_DIR`. In production that directory is `/data/video-exports` on the mounted Railway volume (Dockerfile:8), a different filesystem from `/tmp`, so the rename throws `EXDEV: cross-device link not permitted`. The route's catch-all maps the plain error to **400**. The spec is correct; the app is missing cross-device move handling. This is deterministic in production — every MP4 export render fails the same way — which is why the first-ever production execution of this spec hit it immediately.

Sibling with the identical latent defect: `story-engine/lib/videoComposition.js:322` — compositions render to a temp file and `renameSync` into the same output directory. Same failure class, same production trigger; no composition render can succeed in production either.

### SMALLEST FIX (staged patch plan — do NOT apply from this diagnosis)

One concept, two sites (the two `renameSync(tempOutput, finalPath)` calls):

1. `story-engine/lib/videoExport.js`
   - Add `copyFileSync` to the existing `node:fs` import (lines 5-13).
   - Replace line 399 `renameSync(tempOutput, finalPath);` with an EXDEV-tolerant move:
     ```js
     try {
       renameSync(tempOutput, finalPath);
     } catch (error) {
       if (error?.code !== 'EXDEV') throw error;
       copyFileSync(tempOutput, finalPath);
     }
     ```
     The temp file's cleanup is already handled by the existing `finally` block (`rmSync(temp, …)`), so the copy fallback needs no extra unlink.
2. `story-engine/lib/videoComposition.js:322` — the identical replacement (its import on line 5 likewise gains `copyFileSync`).

No contract, schema, spec, or config changes. Behavior on a single filesystem is byte-for-byte unchanged (rename still used; the copy path runs only where rename is impossible).

### PROOF PLAN

- **Local (decisive):** re-run the exact-head repro sequence with the output dir on a different filesystem from the temp dir (the `/dev/shm` variant used above). Before the fix: 400 EXDEV. After: render **201**, export `complete`, MP4 download 200 with matching byte size, duplicate render 200 with `reused: true` — i.e., the rest of spec test 1's render assertions.
- **Unit:** `node --test test/videoExport.test.js test/videoComposition.test.js` green (the existing suites exercise `renderStoryVideoExport` directly).
- **Production:** the next Production Proof run — test 1 passes the line-223 assertion and proceeds into the download/idempotency assertions for the first time. If it still 400s after this fix, the failed export's `receipt_json` in the production DB names the exact remaining error (the ffprobe/encode branch ranked second above) — read it before any further change.
- **Guard:** the cross-filesystem repro is the recurrence guard; add it as a note in the staged PR body so the fix lands with its witness. (A permanent automated version would set `L99_VIDEO_OUTPUT_DIR` to a second tmpfs in the export test — optional follow-up, not required for the fix.)

### RISK

Low. The fallback copies one rendered file (proof-size renders are ~100 KB; full-size renders still a single file copy) only on filesystems where rename cannot work. No change to fingerprints, idempotency, receipts, or the download path. The one new failure mode is a copy that itself fails (e.g., volume full) — it throws the same way rename failure does today, so error behavior is preserved.

### ROLLBACK

Revert the single staged commit touching the two files. Exports already written to `/data/video-exports` remain valid, readable files; no data migration exists to unwind.

---

## FAILURE B — MakeVideo import rejected: "Production mode options are unavailable"

Spec: `story-engine/e2e/video_engine.spec.js:336-359` (test 3), assertion at line 349 expecting `#makeVideoImportStatus` to show "Imported 2 draft beats". Production instead showed `Import rejected: Production mode options are unavailable. Reload when connected.`

### REALITY

- **VERIFIED (source, exact head):** the message is thrown at `story-engine/public/video_studio.js:296`, inside the MakeVideo file-import change handler (lines 290-308): `if (!options?.modes?.live_action) throw new Error('Production mode options are unavailable. Reload when connected.');`
- **VERIFIED (source):** `options` is a module-level `let options = null` (line 3), populated only by `loadOptions()` (lines 262-275), which fetches `GET /api/video-engine/options`. Page init (line 320) fires `Promise.all([loadOptions(), loadRendererStatus()])` — **nothing gates the import control on that promise**: the file input (`public/video_studio.html:33`, `data-testid="makevideo-file"`) is enabled from first paint, and the handler never awaits options before checking them.
- **VERIFIED (endpoint healthy):** the options route (`story-engine/routes/videoEngine.js:104-124`) returns the full `VIDEO_ENGINE_OPTIONS` payload including `modes.live_action`. In the same production run, test 1 asserted `options.modes.live_action.label === 'Live Action'` against this endpoint and passed, and test 2 passed after selecting `live_action` in the page's `#mode` select — an option that exists only if `loadOptions()` succeeded in production. The endpoint, its payload, and its production config are not the problem.
- **VERIFIED (live check):** an unauthenticated `GET https://storyengine.jussco.company/api/video-engine/options` returns **401** — the endpoint is auth-gated, as designed; the page's fetch carries the established session cookie, so this does not block the page flow (and test 2 proves it doesn't).
- **VERIFIED (controlled reproduction at the exact head):** driving the real page in Chromium against a local server at `8874647e`, replicating test 3's steps (session, goto `/video_studio.html`, wait only for the import section to be visible, set the file):
  - Control (options fetch unobstructed): status shows **"Imported 2 draft beats from "Imported concept" (9s planned)… No job submitted."** — the spec's expected outcome.
  - With the `/api/video-engine/options` response delayed 1500 ms (ordinary production network/cold-start latency): status shows **"Import rejected: Production mode options are unavailable. Reload when connected."** — the exact production failure text, reproduced on demand.
- **Why the spec loses the race in production but not locally:** test 3 waits only for the import section's visibility (spec lines 343-348), which does not depend on the options fetch; test 2's assertions (populated selects, renderer lane text) implicitly wait for `loadOptions()` to finish. Against localhost the fetch resolves in milliseconds and the race is invisible; against Railway it does not. Once the handler throws, the rejection text is final — the spec's retrying `expect` cannot recover it because the import never re-runs.

### ROOT CAUSE

**VERIFIED:** front-end wiring bug — an async-dependency race in `public/video_studio.js`. The MakeVideo import handler hard-requires state (`options.modes.live_action`) that is loaded asynchronously at page init, without awaiting it, retrying it, or disabling the control until it arrives. Root-cause class: **front-end wiring bug** — not missing production env/config, and not an endpoint error (both disproven above). The app side is stale; the spec encodes the intended behavior (the error string itself — "Reload when connected" — describes a transient state the handler treats as fatal).

### SMALLEST FIX (staged patch plan — do NOT apply from this diagnosis)

One file, `story-engine/public/video_studio.js`, inside the import handler, immediately before the existing check at line 296 — await the options load if it hasn't landed yet (`loadOptions()` is idempotent: it refetches and repopulates the selects):

```js
if (!options?.modes?.live_action) { try { await loadOptions(); } catch { /* keep the existing error below */ } }
if (!options?.modes?.live_action) throw new Error('Production mode options are unavailable. Reload when connected.');
```

Two added lines; the existing error, message, and all downstream behavior are unchanged. Alternatives considered and rejected as larger than necessary: disabling the file input until options resolve (HTML + JS state changes), or storing the init promise and awaiting it (equivalent effect, touches the init line as well).

### PROOF PLAN

- **Local (decisive):** re-run the delayed-options reproduction above (1500 ms delay on `/api/video-engine/options`, test 3's exact steps). Before the fix: the production rejection text. After: "Imported 2 draft beats…", `#actionBeats` populated, and the second (invalid 13-shot) import still rejected — both halves of test 3.
- **Regression:** the no-delay control case is unchanged; the other studio flows that read `options` (`renderLookNotes`) are untouched.
- **Production:** the next Production Proof run — test 3 passes both import assertions.

### RISK

Minimal. If options genuinely cannot load (endpoint down), the handler now makes one retry fetch and then shows the same error it shows today — strictly better, no new failure mode. No auth, contract, or data impact; the import still creates no job (`createRequests` stays 0, as the spec asserts).

### ROLLBACK

Revert the single-file change in `public/video_studio.js`. No state, no migration.

---

## STANDING HAZARD — recorded, no action

The scoped-key creator probe has still never run. In spec test 1 it sits **after** the render assertion (line 223): the scoped-headers workspace-list 403 check (lines ~265-268) and everything downstream — MP4 download, idempotent re-render, immutability 409, and the control-room/video-studio browser sections — have never executed against production, because test 1 dies at the render. Failure A's fix is what unblocks the first-ever run of all of it; expect the next proof run to surface whatever those steps hold, one layer deeper, exactly as the last three runs each peeled one layer.

## Next gate

Both fixes staged in this plan only (WIP limit). When a slot opens or Ray names them: one PR carrying the Failure A patch (2 files, one class) and one carrying the Failure B patch (1 file), each with its reproduction above as the PR body's proof, then a Production Signal dispatch to watch test 1 and test 3 run end to end.
