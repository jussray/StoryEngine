# Agent log

## 2026-12-30 — StoryEngine front-door proof correction

- Base: `0e98fca345e30d02c8fe6e9a28f0df2c739ac9c7`. Failed run: https://github.com/jussray/StoryEngine/actions/runs/52684908650 (artifact 18213339059).
- Observed: real edge HTML contained the already-pinned WebMCP bridge immediately before the already-pinned search metadata; the existing normalizer removed the metadata but left the bridge. Origin and edge were both HTTP 200 in the archived trace.
- Repair: recognize the alternate contiguous ordering only when the exact pinned metadata fingerprint and unique pinned bridge are present; retain existing strictness for unknown, changed, duplicated or interposed scripts. No runtime markup, product page, provider settings, payment or route change.
- Regression: local Node 22.16.0, byte-verified original verifier blob `5d68a4af3ba3266374dca4765fa34d72c20a7a89`, focused tests before 5/7 passed and after 7/7 passed, including actual archived edge/origin comparison. Six synthetic regression cases committed in `story-engine/test/homepage-provider-order.test.js`; raw archive stays outside repository. Full repository suite on required Node 24 and hosted exact-head CI not yet verified.
- Fix commit: `ed8b5b242957e0708c169b35b14ff249fe25232f`. Rollback on the repair branch via normal reviewed reverts of the repair and accompanying regression/log commits; preserve history and do not deploy or change provider settings.
- Founder feedback: preserve individual product pages/domain views; repair and verify rather than merely report; no protected releases without authorization.


## 2026-12-31 — Production proof timing correction

- Base: d308931ba22dcfb9c445c681e2e7b43893d162c8. Failed job 163875665597 observed a stale expected runtime SHA and HTTP 502.
- Move browser installation before runtime resolution; all other workflow lines unchanged. Static ordering assertion failed on baseline and passed on candidate. Full local suite and hosted proof not run. HTTP 502 remains unresolved.
- Founder feedback: repair rather than report; preserve product views. Rollback: revert this commit through normal reviewed workflow.


## 2027-01-02 — StoryEngine Makeover OS and tier correction
- Change: made the existing Superthink and Superspeed tier descriptions operationally distinct; added the StoryEngine-specific Makeover OS, command registration, rights/continuity prompt pack, and contract test.
- Why: the creative workspace needs a project-specific modernization path grounded in creator intent, canon, drafting, continuity, and export readiness, not a generic app makeover.
- Evidence: candidate base `23cad297ecfe17b14da3722a2415f78ac6482033`; branch `feat/storyengine-superthink-superspeed-os-20270102`. New Node contract test is under the repository's existing root `test/` suite. Hosted exact-head CI and Playwright remain unobserved.
- Rollback: revert this one candidate commit on the same branch; preserve existing history.
- Founder feedback + reason: preserve creator authorship and source rights; no publication without approval; no agent money movement; human-impacting decisions remain with the relevant human; killswitches fail closed.
- Approvals needed: exact-head tests, Playwright for any changed UI, independent review, and separate creator/founder approval for shared-canon mutation or publication.
