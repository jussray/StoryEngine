# StoryEngine AI tooling

The canonical repository is `jussray/StoryEngine`. The checked-in MCP configuration is validated by `scripts/verify_mcp_config.py`. Treat the active configuration and its validation results as authority, not old pull-request descriptions.

## Guarded integrations

- GitHub: repository tooling in lockdown mode and explicit read-only mode, with the configured toolsets.
- Supabase: project-scoped, read-only database and documentation access.
- Context7: documentation retrieval.
- Playwright: isolated Chromium using the version pinned in the MCP configuration.

Inspect `.mcp.json` and `.vscode/mcp.json` for the current settings. Use the existing repository CI and promotion gates; never embed authorization headers, access keys, or model credentials in committed configuration. Provider authorization and deployment approval are separate from connector availability.

## External research boundaries

- **GitHub:** repository, pull-request, Actions, and security evidence with allow-listed toolsets, lockdown mode, and explicit read-only mode. Repository mutations belong to a separately authorized workflow, not this research configuration.
- **Bright Data:** optional VS Code/Codespaces configuration, kept outside the active MCP manifest in `.vscode/mcp.bright-data.example.json`. The example pins the package and prompts for `API_TOKEN`. Do not activate it until a runtime tool inventory and an enforced public npm/PyPI-only request boundary have been verified. `GROUPS=code` is not a security boundary: newer versions map it to broader scraper tools.
- **Microsoft Learn:** current official Microsoft technical documentation and code samples; no authentication required.

The committed root `.mcp.json` remains credential-free. Bright Data is not enabled in either active manifest. Any future approved local configuration must keep the API token outside the repository.

Bright Data Pro Mode, browser automation, ecommerce tools, broad scraping, and general web-data groups are not authorized for this integration. The example is not proof that the provider enforces this boundary. Package metadata is advisory and cannot establish authorization, provenance, tenant boundaries, promotion approval, incident truth, or production state.

Do not send tenant identifiers, user identifiers, cache entries, provenance artifacts, event-bus records, incident evidence, private prompts, credentials, or production traces to external MCP tools.

Existing main-branch GitHub toolsets and lockdown mode, read-only project-scoped Supabase, Context7 and isolated Playwright configurations are retained; GitHub research access is further restricted to read-only. The external-tool restrictions above apply to all integrations; do not interpret tool configuration as runtime authorization.

## Model evaluation

GitHub Models was retired on July 30, 2026. Its inference API is not a supported integration; do not restore the historical Models smoke workflow or its endpoint. See the [GitHub retirement notice](https://docs.github.com/en/github-models).

Use the repository's maintained model-provider routing and CI smoke coverage rather than introduce a second provider solely for the retired workflow. Keep smoke inputs synthetic and exclude tenant content, credentials, and production records. A provider failure must remain distinguishable from a passing application test. Model output cannot grant merge, deployment, or production-mutation authority.

## Verification

Run `python scripts/verify_mcp_config.py` from the repository root and inspect the applicable exact-head CI checks. Connector configuration and source-level validation do not establish live provider access.
