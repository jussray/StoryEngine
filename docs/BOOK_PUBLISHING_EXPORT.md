# Private book export

Authenticated workspace members can GET /api/workspaces/:workspace_id/exports/epub for a private text-only draft, or POST the same endpoint with JSON author and language for an explicitly credited draft. Both use the stored story title and saved chapters. Source chapters are not changed or sent to a retailer. No publishing, payment, or account operations occur. Existing manuscript size limits are checked before loading chapters. The EPUB archive is not a release approval or verified retail product.

Remaining gates: EPUBCheck and Kindle Previewer, rights and AI-content disclosures, cover art, accessibility and fixed-layout illustrations, print interior and cover PDFs with trim/bleed/margins and embedded fonts, UI download and independent live route proof. Adult account-owner approval is needed for external submission. Do not log private manuscript text.

Security limit: the private EPUB builder enforces both an 8 MiB manuscript-source cap and a 16 MiB **uncompressed archive** cap, including ZIP headers and XML-entity expansion. Excessive output returns a bounded export failure without a partial download. These are resource limits, not assertions of EPUBCheck compliance or retailer acceptance.
