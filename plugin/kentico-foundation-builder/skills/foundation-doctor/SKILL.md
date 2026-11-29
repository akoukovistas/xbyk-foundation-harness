---
name: "foundation-doctor"
description: "Checks that this machine and assistant session can run a Kentico foundation build: the kfb tool, .NET SDK and ASP.NET Core runtime, Xperience templates, SQL Server, Node.js, git long paths, Claude Code, the Xperience licence, the kentico-web-development plugin, and a connected and authorised Kentico Docs MCP. Use before the first foundation build on a machine, when a build's preflight blocks, or when the user asks whether they are set up to build a foundation project."
compatibility: "Requires a shell, Node.js, and the kfb foundation tool (KFB_HOME). Kentico Docs MCP is checked, not required to run the check."
---

# Foundation doctor

Report whether a foundation build can start here, and what to fix first. Read `../_shared/references/kfb.md` before running any `kfb` command.

The build's own preflight runs the same checks and blocks on the same problems, so a clean doctor report means `kfb build` will not stop on its environment. A `kfb doctor` command is planned; if `kfb help` lists it, run `kfb doctor --json`, report its result, and skip the manual checks below.

## Steps

1. **Locate the tool.** Resolve `kfb` as described in `../_shared/references/kfb.md` and run `kfb version`. If `KFB_HOME` is unset or the command fails, that is the first blocker.

2. **Run the checks.** Run each check and record ok, warning, or blocker, with the observed value:

   | Check | How | Blocker when |
   |---|---|---|
   | .NET SDK | `dotnet --list-sdks` | none installed |
   | ASP.NET Core runtime | `dotnet --list-runtimes` | no `Microsoft.AspNetCore.App` with the newest SDK's major version |
   | Xperience templates | `dotnet new list kentico` | warning if `Kentico.Xperience.Templates` is missing or not the version the tool pins (see `kfb build --help`, `--xperience-version`) |
   | SQL Server | Windows: `sqllocaldb info MSSQLLocalDB`; macOS: a reachable SQL Server container | no reachable instance |
   | Node.js and npm | `node --version` (22.18 or newer), `npm --version` | older Node, missing npm |
   | git long paths | `git config --global core.longpaths` is `true`; on Windows also the `LongPathsEnabled` registry value | warning |
   | Claude Code | `claude --version` | not on PATH |
   | Xperience licence | `XBYK_LICENSE_FILE` points at an existing file | missing; never read or print the file's content |
   | kentico-web-development plugin | installed and enabled for the user (the builders load its skills) | not installed or disabled |
   | Kentico Docs MCP | `claude mcp list` shows it connected, and one docs search tool call in this session returns a result | not connected, or connected but unauthorised (calls fail) |
   | Design comparer | `{KFB_HOME}/vendor/design-validation/node_modules` exists and its Playwright Chromium is installed | missing |
   | Free disk | at least a few GB free at the workspace root | warning |

   Builders run as headless Claude Code sessions that load the user's plugins and MCP servers, so plugin and MCP checks are about the user scope, not this folder's configuration.

3. **Offer fixes, one at a time.** For each blocker, state the fix command and ask before running it. Installing .NET, SQL Server, or Claude Code is the user's job; give the link or command.

4. **Restart when needed.** If a fix installed or registered an MCP server, a plugin, or set an environment variable, say: "Restart your assistant now, then run the doctor again." and stop. They do not load in this session.

## Report back

A table of every check with its status and value, then the blockers in the order to fix them, then warnings. End with one line: ready to build, or not ready and why.

## Failure handling

- A check command is missing (for example `sqllocaldb` on macOS): report the check as not applicable or as a blocker with the reason; never skip it silently.
- The Docs MCP reports connected but its tool call fails: report it as unauthorised and tell the user to complete its sign-in, then restart.
