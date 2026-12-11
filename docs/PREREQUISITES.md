# Prerequisites: what must be set up before an agent session starts

> **Most important:** MCP servers, plugins and environment variables load when a Claude Code session starts. Anything
> registered during a session doesn't take effect until the session restarts. The failure is silent: the CLI reports
> the server as connected, but its tools never appear in the session. Set everything below up first, then restart.

`kfb doctor` checks every item on this page, and `kfb doctor --fix` installs what it safely can. Run it, restart
Claude Code if it says so, and run it again until it reports no blocker.

## Before the session (blocking)

| # | Item | How | Why it can't wait |
|---|---|---|---|
| 1 | **Kentico Docs MCP**, registered at user scope **and authorised** | `claude mcp add --scope user --transport http kentico.docs.mcp https://docs.kentico.com/mcp`, then `/mcp` in a new session to authorise it (or connect it as a claude.ai connector) | Registration alone isn't enough: the server reports "Connected" while every tool call fails, and builders then fall back to remembered, often wrong, API shapes. The build's headless sessions load user-scope servers, so a project-scope registration is invisible to them. `kfb doctor --probe` makes a real call |
| 2 | **KentiCopilot `kentico-web-development` plugin** | `claude plugin marketplace add Kentico/xperience-by-kentico-kenticopilot`, then `claude plugin install kentico-web-development@xperience-by-kentico-kenticopilot` | The builders use its skills. Plugins installed mid-session don't load |
| 3 | **`kentico-foundation-builder` plugin** (to drive `kfb` from an agent) | `claude plugin marketplace add akoukovistas/xperience-community-foundation-harness`, then `claude plugin install kentico-foundation-builder@xperience-community-foundation-harness` | Same loading rule |
| 4 | **Playwright MCP** | `claude mcp add --scope user playwright -- npx @playwright/mcp@latest` | Builders and the design skills use it to look at pages |
| 5 | **Figma MCP** (Figma input only) | See the Figma documentation for the remote server, then authorise it | The agent reads frames, variables and text through it |
| 6 | **`KFB_HOME` and `XBYK_LICENSE_FILE`** | User environment variables: the harness clone, and the licence file's path | The plugin finds `kfb` through `KFB_HOME`; the build passes the licence by path only |
| 7 | **`git config --global core.longpaths true`** | One-off | Xperience CI repository paths exceed the Windows 260-character limit |
| 8 | **.NET SDK and ASP.NET Core runtime** | `dotnet --list-sdks`, `dotnet --list-runtimes`; `dotnet new install Kentico.Xperience.Templates` | An SDK alone builds but can't run the site; the project targets the latest template's framework |
| 9 | **SQL Server** | LocalDB on Windows (`sqllocaldb info`) | Provisioning creates the database on it |

## Recommended: the Kentico feedback MCP

Optional, and nothing blocks without it, but **expected of Kentico partners**. With it, every builder session tells
Kentico what got in its way (a wrong Docs answer, a failing Management API call, an unclear platform error), anonymised,
and the build report lists what was sent. Kentico gives partners the server's URL and a key; register it at user
scope under this exact name:

```text
claude mcp add --scope user --transport http kentico-feedback <url> --header "Authorization: Bearer <key>"
```

A registration made earlier against another host fails to connect: remove it (`claude mcp remove kentico-feedback -s user`)
and add it again with the URL Kentico gave you.

Start a new session afterwards. `kfb doctor` and the build's preflight warn when it isn't registered (no key set up),
and separately when it is registered but can't connect. The key is a secret: keep it in the user-scope Claude config
only, never in a brief, a workspace or a report.

## Created by the build, not by you

The **Management API** and the **Kentico Management MCP** need a running site, so no session can have them before the
site exists. The harness handles this:
- step 01 provisions the site and the Management API;
- it writes the Management MCP into the generated workspace;
- it starts each stage's builders in new sessions that load it.

Builders that need content operations before the MCP is loaded call the REST API directly:
`POST http://localhost:<port>/kentico-api/management/...` with the workspace's secret.

## Versions

`kfb build` always builds on the latest stable Xperience release on NuGet; `--xperience-version` exists for the owner to name another. Security pins for transitive packages are added only on releases that need them, so they never hold back a newer one. A stage
whose pack sets `minXperienceVersion` updates an older workspace in place first. The Management API package always
matches the Xperience version, and the Management MCP reads its toolset from the running site at start-up, so restart
it after any package update.
