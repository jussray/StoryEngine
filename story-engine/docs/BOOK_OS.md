# StoryEngine Book OS

The seven book prompts as first-class backend capabilities, in pipeline
order: idea -> outline -> chapter -> authority -> title/cover -> editor ->
KDP strategy. Ordered by the founder 2026-12-19; implemented in-repo
2026-12-24.

| Stage | Capability id | Name |
|---|---|---|
| 1 | `book-idea-generator` | Book Idea Generator |
| 2 | `viral-book-outline-creator` | Viral Book Outline Creator |
| 3 | `full-chapter-writer` | Full Chapter Writer |
| 4 | `authority-builder` | Authority Builder |
| 5 | `book-title-cover-genius` | Book Title & Cover Genius |
| 6 | `editor-proofreader` | Editor & Proofreader |
| 7 | `instant-publishing-strategy-kdp` | Instant Publishing Strategy (Amazon KDP) |

## Where it lives

- `lib/bookOsPrompts.js` — versioned prompt assets, input validation,
  output contracts, metadata-only catalog. Prompt bodies are product
  internals and never leave the server.
- `lib/bookOsService.js` — runs a capability through the injected model
  boundary; idempotent receipts (same capability + inputs + key returns
  the stored receipt, never a second model call).
- `routes/bookOs.js` — workspace-authenticated endpoints; receipts
  persist in `book_os_runs`.
- `test/bookOs.test.js` — guard suite: all seven present, catalog leaks
  no prompt text, render/validate/dedupe/fail-closed behavior.

## Endpoints

- `GET /api/book-os/:workspace_id/catalog` — capability metadata
  (id, name, stage, version, inputs, output fields, prompt hash).
- `POST /api/book-os/:workspace_id/run` —
  `{ "capability_id": "...", "input": { ... }, "idempotency_key": "..." }`
  returns the receipt `{ run_id, capability_id, prompt_version,
  prompt_hash, idempotency_key, deduplicated, output }`.

Errors: `400 BOOK_OS_INPUT` (missing/unknown inputs, named),
`502 BOOK_OS_OUTPUT` (model output violated the contract, fields named).

## Rules

- No invented reviews, ratings, sales, credentials, or income promises —
  enforced in every prompt's guardrails, including the KDP planner
  (Amazon-policy-safe moves only).
- Prompt changes bump `BOOK_OS_VERSION`; receipts pin the exact prompt
  hash that produced an output.
- Charging/entitlement is untouched by this module: runs ride the
  existing workspace access boundary.
