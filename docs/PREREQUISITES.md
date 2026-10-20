# Prerequisites — what must be configured *before* an agent session starts

> **The single most important thing on this page:** MCP servers and plugins are loaded
> when the agent session starts. Anything registered *during* a session does not take
> effect until the session restarts. If a brief says "use MCP X" and the agent adds MCP X
> as its first step, **that MCP will not work for the entire run** — and the failure is
> silent: the CLI reports the server as connected, but its tools never appear in the
> agent's toolset.
>
> Everything in the "before the session" table below must therefore be done by a human,
> or by a setup script, *ahead of time*. This is a hard ordering constraint, not a
> nice-to-have.

## Before the session (blocking)

| # | Item | How | Why it can't wait |
|---|---|---|---|
| 1 | **Kentico Docs MCP** — registered **and OAuth-authorized** | `claude mcp add --transport http kentico-docs https://docs.kentico.com/mcp`, then `/mcp` → authorize | Registration alone is not enough. The server reports "Connected" while every tool call fails. Nearly every KentiCopilot skill instructs the agent to verify APIs against this server, so without it the agent falls back to memorized (and demonstrably wrong) API shapes. |
| 2 | **Kentico feedback MCP** | `claude mcp add --transport http --scope user kentico-feedback <url> --header "Authorization: Bearer <key>"` | Added mid-session it connects but exposes no tools. Workaround if you're already mid-run: the REST door at `POST <base>/v1/feedback` works immediately with the same bearer key. |
| 3 | **Playwright MCP** | `claude mcp add --scope user playwright -- npx @playwright/mcp@latest` | Same loading constraint. |
| 4 | **KentiCopilot plugins** | `claude plugin marketplace add Kentico/xperience-by-kentico-kenticopilot`<br>`claude plugin install kentico-web-development@xperience-by-kentico-kenticopilot` | Plugins ship their own `.mcp.json`; installing mid-session does not activate the servers they declare. |
| 5 | **`git config --global core.longpaths true`** | one-off | Xperience CI repository paths exceed the Windows 260-character limit. |
| 6 | **A license key** | file path, passed to dbmanager via `--license-file` | The one genuinely manual input. |
| 7 | **.NET SDK + matching runtime** | `dotnet --list-sdks`, `dotnet --list-runtimes` | An SDK alone builds but cannot run — you need the `Microsoft.AspNetCore.App` runtime for the project's target framework. |
| 8 | **SQL Server** | LocalDB, Express, or a container | dbmanager needs a reachable instance. |

## After the site exists (still needs a restart to use via MCP)

| # | Item | How |
|---|---|---|
| 9 | **Management API** | `dotnet add package Kentico.Xperience.ManagementApi --version <matching>-preview`, `AddKenticoManagementApi(o => o.Secret = ...)`, `UseKenticoManagementApi()` |
| 10 | **Management MCP** | `npx @kentico/management-api-mcp@latest` with `MANAGEMENT_API_URL` + `MANAGEMENT_API_SECRET` |

Item 10 is unavoidably circular: the Management MCP can only be configured once the site
exists, and the site only exists partway into the build — so it can never be available in
the same session that creates it.

**Route around it:** the MCP is a thin wrapper over an HTTP API. The same operations are
available immediately at `POST http://localhost:<port>/kentico-api/management/...` with
`Authorization: Bearer <secret>`. An agent mid-session should call the REST API directly
rather than stalling for a restart. This project does exactly that.

## Version pinning that actually matters

| Component | Value used here | Constraint |
|---|---|---|
| Xperience by Kentico | `31.8.3` | Template default TFM is **net10.0** as of 31.7.x |
| `Kentico.Xperience.ManagementApi` | `31.8.3` | Must match the Xperience version; the `-preview` suffix was dropped at 31.8.3 |
| `@kentico/management-api-mcp` | `latest` (reads its toolset from the running app) | Restart the MCP server after any Xperience package update — it reads its toolset from the running app at startup |
| `Kentico.Xperience.Lucene` | `15.0.5` | Requires `Kentico.Xperience.Core >= 31.0.0` |

## Reproducing this build from zero

```bash
git config --global core.longpaths true
# ... register MCPs 1-4 above, authorize the Docs MCP, then RESTART the agent client ...
dotnet new install Kentico.Xperience.Templates@31.8.3
dotnet new kentico-xperience-mvc -n Starbound.Web -o src/Starbound.Web
cd src/Starbound.Web && dotnet tool restore
dotnet kentico-xperience-dbmanager -- -s "(localdb)\MSSQLLocalDB" -d "Starbound" \
  -a "<admin-password>" --hash-string-salt "<guid>" --license-file "<path>/license.txt"
dotnet run          # NOT `dotnet run --urls ...` — Kentico's parser rejects unknown switches
```
