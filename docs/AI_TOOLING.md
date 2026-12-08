# L99 — MCP tooling boundary

L99 treats isolation, provenance, revocation, evidence, and rollback as runtime contracts. MCP tools may improve development research, but they do not become part of the production trust chain.

## MCP servers

- **GitHub:** repository, pull-request, Actions, and security evidence with allow-listed toolsets, lockdown mode, and explicit read-only mode. Repository mutations belong to a separately authorized workflow, not this research configuration.
- **Bright Data:** optional VS Code/Codespaces configuration, kept outside the active MCP manifest in `.vscode/mcp.bright-data.example.json`. The example pins the package and prompts for `API_TOKEN`. Do not activate it until a runtime tool inventory and an enforced public npm/PyPI-only request boundary have been verified. `GROUPS=code` is not a security boundary: newer versions map it to broader scraper tools.
- **Microsoft Learn:** current official Microsoft technical documentation and code samples; no authentication required.

The committed root `.mcp.json` remains credential-free. Bright Data is not enabled in either active manifest. Any future approved local configuration must keep the API token outside the repository.

Bright Data Pro Mode, browser automation, ecommerce tools, broad scraping, and general web-data groups are not authorized for this integration. The example is not proof that the provider enforces this boundary. Package metadata is advisory and cannot establish authorization, provenance, tenant boundaries, promotion approval, incident truth, or production state.

Do not send tenant identifiers, user identifiers, cache entries, provenance artifacts, event-bus records, incident evidence, private prompts, credentials, or production traces to external MCP tools.

Existing main-branch GitHub toolsets and lockdown mode, read-only project-scoped Supabase, Context7 and isolated Playwright configurations are retained; GitHub research access is further restricted to read-only. The external-tool restrictions above apply to all integrations; do not interpret tool configuration as runtime authorization.
