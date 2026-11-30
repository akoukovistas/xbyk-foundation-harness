---
name: "foundation-doctor"
description: "Checks that this machine and assistant session can run a Kentico foundation build: the kfb tool, .NET SDK and ASP.NET Core runtime, Xperience templates, SQL Server, Node.js, git long paths, Claude Code, the Xperience licence, the kentico-web-development plugin, and a connected and authorised Kentico Docs MCP. Use before the first foundation build on a machine, when a build's preflight blocks, or when the user asks whether they are set up to build a foundation project."
compatibility: "Requires a shell, Node.js, and the kfb foundation tool (KFB_HOME). Kentico Docs MCP is checked, not required to run the check."
---

# Foundation doctor

Report whether a foundation build can start here, and what to fix first. Read `../_shared/references/kfb.md` before running any `kfb` command.

The build's own preflight runs the same checks and blocks on the same problems, so a clean doctor report means `kfb build` will not stop on its environment.

## Steps

1. **Locate the tool.** Resolve `kfb` as described in `../_shared/references/kfb.md` and run `kfb version`. If `KFB_HOME` is unset or the command fails, that is the first blocker.

2. **Run the doctor:**

   ```text
   kfb doctor --json
   ```

   It prints `kind: "kfb-doctor"`, `exitCode`, `error`, `ready`, `restartRequired` and one entry per check (`id`, `status` ok, warning, blocker or skipped, `message`, `fix`). It covers the .NET SDK and ASP.NET Core runtime, the Xperience templates, SQL Server, Node.js and npm, git long paths, disk space, Claude Code, the licence (`XBYK_LICENSE_FILE` or `--license`), the `kentico-web-development` plugin, the Kentico Docs MCP, the Playwright and Management MCP servers, the Kentico feedback MCP, and the design comparer with its Chromium. Add `--probe` to test the Docs MCP from a headless session (a few cents): a server that reports connected but isn't authorised fails every call.

   Builders run as headless Claude Code sessions that load the user's plugins and MCP servers, so plugin and MCP checks are about the user scope, not this folder's configuration.

3. **Offer fixes.** `kfb doctor --fix` performs the safe, idempotent ones (plugin marketplace and install, MCP registration, Playwright). Ask before running it. Installing .NET, SQL Server or Claude Code, and the licence, are the user's job: give the check's `fix` text.

4. **Restart when needed.** If `restartRequired` is true, or anything registered an MCP server, a plugin or an environment variable, say: "Restart your assistant now, then run the doctor again." and stop. They don't load in this session.

## Report back

A table of every check with its status and value, then the blockers in the order to fix them, then warnings. When `feedback-mcp` warns, say once that it is optional but expected of Kentico partners, and give its `fix`; never treat it as a blocker or ask for the key. Never print the server's registration (`claude mcp get`): it shows the key. End with one line: ready to build, or not ready and why.

## Failure handling

- `kfb doctor` exits 2 (a harness error): report its `error`; if it looks like a defect in the tool, offer `foundation-report-issue`.
- The Docs MCP reports connected but its tool call fails: report it as unauthorised and tell the user to complete its sign-in, then restart.
