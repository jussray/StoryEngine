# StoryEngine AI tooling

The canonical repository is `jussray/StoryEngine`. The checked-in MCP configuration is validated by `scripts/verify_mcp_config.py`. Treat the active configuration and its validation results as authority, not old pull-request descriptions.

## Guarded integrations

- GitHub: repository tooling in lockdown mode, with the configured toolsets.
- Supabase: project-scoped, read-only database and documentation access.
- Context7: documentation retrieval.
- Playwright: isolated Chromium using the version pinned in the MCP configuration.

Inspect `.mcp.json` and `.vscode/mcp.json` for the current settings. Use the existing repository CI and promotion gates; never embed authorization headers, access keys, or model credentials in committed configuration. Provider authorization and deployment approval are separate from connector availability.

## Model evaluation

GitHub Models was retired on July 30, 2026. Its inference API is not a supported integration; do not restore the historical Models smoke workflow or its endpoint. See the [GitHub retirement notice](https://docs.github.com/en/github-models).

Use the repository's maintained model-provider routing and CI smoke coverage rather than introduce a second provider solely for the retired workflow. Keep smoke inputs synthetic and exclude tenant content, credentials, and production records. A provider failure must remain distinguishable from a passing application test. Model output cannot grant merge, deployment, or production-mutation authority.

## Verification

Run `python scripts/verify_mcp_config.py` from the repository root and inspect the applicable exact-head CI checks. Connector configuration and source-level validation do not establish live provider access.
