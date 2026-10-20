# The harness

How a run works, what it leaves behind, how to resume one, and how to read the evidence. The
approved plan is the authority on scope; this document is the authority on mechanics.

## The shape of a run

```
build.ps1
  0  scripts/Test-Environment.ps1        toolchain, LocalDB started, claude + MCP list, license path, disk
  1  ingest/Invoke-Ingest.ps1            URL -> runs/<runId>/stages/<stageId>/{stage-spec.json,build_resources/}
     (or -BuildResourcesPath)            a prepared stage-input set, copied into the same place
  2  scripts/New-FoundationWorkspace.ps1 step 01: project, database, ports, agent resources, tools, first commit
  3  scripts/Invoke-StagePipeline.ps1    per stage: resolve spec -> render -> site up -> mcp gate ->
                                         work packages -> gates -> judges -> fix loop -> checkpoint
  4  build-result.json + BUILD-REPORT.md
```

Stages are strictly sequential: they share a database and a CI repository, and each stage's output is
the next one's input. **Stage N+1 refuses to start unless N is green.**

Inside a stage, work packages in the same `Group` run concurrently as child processes, each with its
own session id, budget, timeout and evidence folder. At most one package per group may set
`Builds = $true`, and only that one may build or restart the site - two packages can own code (stage
05 builds search and the map side by side), but they cannot share one build output.

## Where everything lands

Two separate places, on purpose:

| | |
|---|---|
| `runs/<runId>/` in this repository (gitignored) | The authoritative stage inputs and **all** evidence. The builder can write anywhere in its workspace, so the criteria it is graded against live outside it, exposed read-only through `--add-dir` and SHA-256 verified before each judge run. |
| `C:\xbyk-builds\<slug>-<ts>\` | The workspace: the generated Xperience project, its own git repository, its own database. |

```
runs/<runId>/
  run.json environment.json run-journal.jsonl heartbeat.jsonl
  stages/<stageId>/stage-spec.json build_resources/**
  evidence/<stageId>/
    stage-spec.resolved.json           spec + channel origins + the run block
    prompt-<wp>.md requirements.md     what the builder was actually told
    builder-<wp>-<n>.out.jsonl         the stream, line by line, as it arrived
    builder-<wp>-<n>.err.log .debug.log .result.json
    transcript.<sessionId>.jsonl       copied on EVERY outcome, not only on success
    gates/gate-<id>.json gates/<id>.log
    judge-{static,runtime}-<n>.json judge-merged-<n>.json criteria-hash.json
    FIX-BRIEF-<n>.md
  build-result.json BUILD-REPORT.md
```

`run-journal.jsonl` is the timeline: `run-start`, `stage-start`, `wp-start`, `wp-end`, `gate`,
`judge`, `fix`, `checkpoint`, `downgrade`, `stage-end`, `interrupted`, `run-end`. Every append takes
a named mutex, because work packages write to it from concurrent processes. The mutex name is a SHA-256 digest of the
journal path (`String.GetHashCode()` is randomized per .NET process — the earlier hash-based name gave every writer its own
mutex and lost 02.2's `wp-start` in paid run #3), and the append itself holds an exclusive `FileStream` with a retry.

## Reading the evidence

Start at `BUILD-REPORT.md`. It says what is green, how each claim was established, what was
downgraded, and what needs a human. Then:

- **A stage failed.** `evidence/<stageId>/gates/gate-*.json` - the first result with
  `passed: false` is the cause; the rest of that pass did not run. Each blocker carries the
  requirement, the evidence and a `reproduce` command you can paste.
- **A session ended oddly.** `builder-<wp>-<n>.result.json` carries `terminalStateClass`:
  `budget-exhausted`, `context-overflow`, `rate-limit`, `api-error`, `timeout`, `idle-timeout`,
  `permission`, `completed` or `unknown`. `permissionDenials` lists tool calls the session was
  refused - a denial does not fail a run, the model just carries on without the tool, which is how
  work silently does not happen.
- **A judge failed.** `judge-<kind>-<n>.json` has `findings` (what is not met) and
  `checkedRequirements` (every graded acceptance id, exactly once). `coverageProblems` non-empty
  means the judge did not grade everything and the harness failed it for that alone.
- **An advisory gate.** A gate in the stage's `MinorGates` always reports `passed: true` with
  `minor: true`. The report marks it `(advisory)` and refuses to call an acceptance item met on its
  strength.

## Resuming

```
pwsh build.ps1 -Resume -WorkspacePath C:\xbyk-builds\northwind-20260912-011605
```

`Get-ResumePoint` reads the journal: a stage with a matched `stage-start`/`stage-end` pair whose
outcome is `green` is skipped, an unmatched `stage-start` is **re-entered** from the beginning of
that stage, and `-Force` re-runs a green one. Work packages that finished are recorded, so a resume
can report what already ran. A package whose last `wp-start` has no `wp-end` (the harness died under it:
a reboot, a killed process) continues its own session with an "interrupted" note rather than starting
again, so its context is kept and its content is not created twice.

While a run lives, its heartbeat asks Windows to keep the machine and the display awake, so a laptop
does not idle into Modern Standby under a session (koukovistas run 3 lost four hours that way). Closing
the lid or pressing the power button still sleeps the machine; keep it open and on power for a long run.
An ingest session whose stream stalls is resumed once, like a service error, before the ingest fails.

The site comes up *before* the `mcp` gate, not after. An interrupted run takes the site down with
it, and the Management MCP builds its toolset from the running app's OpenAPI document - an `mcp`
gate against a stopped site fails for the wrong reason. This is the benchmark's root cause, and the
order is what prevents it.

## The `-DryRun` stub

`-DryRun` replaces the `claude` executable with `scripts/stubs/claude-stub.ps1` for **every** session
in the run. Step 01 still runs for real: a real template, a real LocalDB database, a real license
import, a real build and boot. So a dry run exercises the whole pipeline for 0 USD and still proves
the provisioning works.

The stub reads the prompt from stdin, writes `.harness/stub-<sessionId>.log`, appends a line to
`docs/stub-progress.md` in the workspace so there is a real working-tree change to commit, and emits
the same stream-json line sequence the CLI does. Environment variables steer it, set on the child
process only:

| Variable | Effect |
|---|---|
| `CLAUDE_STUB_MODE` | `success` (default), `budget`, `error`, `idle` (emits nothing - the idle watchdog must stop it), `timeout` (keeps emitting - only the wall clock can) |
| `CLAUDE_STUB_ROLE` | `builder` (default) or `judge`; a judge emits a verdict covering every graded id |
| `CLAUDE_STUB_JUDGE_IDS` | the acceptance ids that verdict must cover |
| `CLAUDE_STUB_COST` | simulated `total_cost_usd` (default 0.42) |

It also honours `--max-budget-usd`: a cap below the simulated cost produces
`terminal_reason: budget_exhausted` and exit 1, which is what the real CLI does.

The stub deliberately has **no `param` block**. It stands in for a CLI and is handed argv verbatim
(`-p`, `--model opus`, ...); a param block makes PowerShell try to bind `-p` to a parameter of the
script and the process dies before it reads stdin.

`scripts/stubs/stages.dryrun.psd1` is the manifest the dry run uses: the real stage-02 shape with
every gate a stub cannot possibly satisfy moved to `MinorGates`, so the run exercises every gate
path and the checkpoint without pretending a stub built a website.

## Spike results

Everything below was verified on this machine rather than assumed.

### Claude Code 2.1.268

- **`--output-format stream-json` requires `--verbose`** under `--print`. The CLI's own message:
  `Error: When using --print, --output-format=stream-json requires --verbose`.
  `Invoke-ClaudeHeadless` adds it.
- **`--permission-mode auto` with `--permission-prompts none` silently denies a plain `Write`**:
  exit 0, `is_error: false`, `permission_denials` populated, no file written. Builders therefore run
  with **`acceptEdits`**. The static judge keeps `default` plus `--safe-mode --strict-mcp-config`.
- The final `result` line carries **`terminal_reason`** (`completed`, `budget_exhausted`, ...) and
  **`permission_denials[]`**; a stream may contain **`rate_limit_event`** lines. All three feed
  `Get-TerminalStateClass`, `terminal_reason` first.
- **Budget exhaustion is not an error**: `--max-budget-usd 0.0001` exits 1 with a complete result
  JSON and `terminal_reason: budget_exhausted`. Classified as `budget-exhausted`.
- On Windows a session has **both a `Bash` and a `PowerShell` tool**, and picks either. Every allow
  rule exists in both forms in `agent-resources/settings.json.template`.
- Under `-p` without `--strict-mcp-config` a session sees the machine's claude.ai connectors,
  including the working **Kentico Docs MCP**. Builders and the runtime judge therefore never get
  `--strict-mcp-config`; the static judge always does.
- A **`.mcp.json` server stays "Pending approval"** in a workspace nobody has trusted interactively,
  and `enableAllProjectMcpServers` in the project `.claude/settings.json` does not lift it (the CLI
  skips project settings until the workspace is trusted). Headless sessions therefore receive the
  servers explicitly through `--mcp-config .harness/mcp-servers.json`, and the `mcp` gate treats the
  listing state as a minor finding while the **stdio handshake** is the blocker.
- `--max-turns` does not exist in this version.

### The Kentico project template (31.8.4)

- `dotnet new kentico-xperience-mvc --allow-scripts No` **exits 104** with every file written: the
  blocked post action is `dotnet tool restore`, which step 01 runs itself. Step 01 accepts 104 and
  checks for the `.csproj` instead. (`--allow-scripts` defaults to `Prompt`, which hangs unattended.)
- The template **writes invalid JSON** into `appsettings.json`: the connection string is substituted
  verbatim, so `(localdb)\MSSQLLocalDB` lands as the illegal escape `\M` and every strict JSON reader
  rejects the file - including ASP.NET Core's own configuration provider. Step 01 passes a
  pre-escaped connection string and repairs the file afterwards.
- The template puts **`Directory.Packages.props` inside the project folder**, where it would shadow a
  root one for every project added later. Step 01 moves it to the workspace root and leaves
  `.config/dotnet-tools.json` in the project (contract section 7).
- `dotnet new install <package>@<version>`; the `::` form is deprecated.

### The Management API (31.8.4)

The website channel **is** created in step 01. Verified calls:

```
GET  /kentico-api/management/v1/openapi.json      64 paths, 7 channel-shaped, no auth needed
GET  /kentico-api/management/v1/languages         -> the primary language id
POST /kentico-api/management/v1/channels          -> { "id": "<guid>" }
GET  /kentico-api/management/v1/channels/{id}/scopes
PATCH .../scopes/{scopeId}                        content type application/merge-patch+json
```

Three things that each cost an attempt:

1. **`$type` must be the FIRST property** of the channel payload. It is a polymorphic request and
   System.Text.Json rejects a discriminator that comes later: *"The JSON payload for polymorphic
   interface or abstract type CreateChannelRequest must specify a type discriminator."* PowerShell's
   `ConvertTo-Json` on a plain hashtable does not preserve order - use `[ordered]@{}`.
2. **The root scope is born empty** (F-12): a new website channel's channel-level scope comes back
   `includeChildren: false, allowedContentTypes: []`. Step 01 widens it immediately.
3. **The scope PATCH is RFC 7396 merge patch.** `application/json` answers **415**;
   `application/merge-patch+json` works. Creating a second channel-level scope answers 409.

Required channel fields: `$type`, `name` (code name), `displayName`, `channelSize`
(`Standard`|`Micro`), `primaryLanguageId` (a GUID from `/v1/languages`), `domain` (`localhost:<port>`).

### The Management MCP

`npx @kentico/management-api-mcp@latest` with `MANAGEMENT_API_URL` and `MANAGEMENT_API_SECRET`
answers `tools/list` with **110 tools**, including `create_channel`, `create_channel_scope` and
`update_channel_scope`. `Test-McpStdioServer` in `scripts/modules/gates.psm1` speaks the handshake
and counts them: a server can be listed, configured and reported healthy and still hand a session
zero tools, which is what happened to the benchmark.

### Windows

- `npm` and `npx` **cannot be started through `ProcessStartInfo` as `npm.cmd`** - the shim resolves
  its own module paths against the working directory and fails. `cmd.exe /d /s /c npm ...` works.
  `Get-NativeToolCommand` in `utils.psm1` owns that.
- `sqlcmd` is not on PATH here; `Invoke-SqlNonQuery` tries `Microsoft.Data.SqlClient`,
  `System.Data.SqlClient`, the `SqlServer` module's `Invoke-Sqlcmd` and finally `sqlcmd`, and says
  which are missing if none is there.

## Commands

```powershell
# Preflight only
pwsh scripts/Test-Environment.ps1 -LicenseFile C:\secrets\license.txt

# Register the MCP servers and plugins a session needs (then restart the client)
pwsh scripts/Install-Prerequisite.ps1

# The $0 exercise: step 01 for real, every Claude session stubbed
pwsh build.ps1 -DryRun -BuildResourcesPath fixtures/demo-3page -ProjectName Northwind `
    -Brand 'Northwind Bikes' -LicenseFile C:\keys\license.txt `
    -WorkspaceRoot C:\xbyk-builds -ManifestPath scripts/stubs/stages.dryrun.psd1 -SkipNpmInstall

# A real run from a URL
pwsh build.ps1 -TargetUrl https://example.com -ProjectName Example -LicenseFile C:\secrets\license.txt

# Resume an interrupted run
pwsh build.ps1 -Resume -WorkspacePath C:\xbyk-builds\<slug>-<ts>

# Harness tests
Invoke-Pester -Path scripts/tests -Output Detailed

# One gate by hand
pwsh scripts/Invoke-StageGate.ps1 -Gate build -WorkspacePath <ws> `
    -SpecPath runs/<runId>/evidence/<stageId>/stage-spec.resolved.json `
    -OutPath runs/<runId>/evidence/<stageId>/gates/gate-build.json

# Cleanup: see it first, then do it
pwsh scripts/Remove-FoundationWorkspace.ps1 -WorkspacePath <ws> -WhatIf
pwsh scripts/Remove-FoundationWorkspace.ps1 -All -OlderThanDays 7 -KeepArtifacts
```

## Inside a generated workspace

`CLAUDE.md` is the builder's first read. The sanctioned commands, and why each exists:

| Task | Command | Why not the obvious thing |
|---|---|---|
| Pick up a code change | `pwsh tools/Restart-Site.ps1` | A running site holds `bin/.../*.dll` open, so `dotnet build` fails; a site started before the change serves the old binary. |
| Start / stop / status | `pwsh tools/{Start,Stop,Get}-Site.ps1` | Kentico parses its own command line and rejects `--urls`; bindings go through `ASPNETCORE_URLS`. |
| Regenerate models | `pwsh scripts/regen-models.ps1` | Three passes; `--namespace` only for reusable field schemas, and the generator exits 0 even when it refuses. |
| Check your own work | `pwsh scripts/verify.ps1` | Runs the harness's own gates through `.harness/current-stage.json`, so there is no second implementation to disagree. |
| Management API without MCP | `pwsh tools/Invoke-ManagementApi.ps1` | A subagent inherits neither MCP servers nor plugin skills. |

Secrets live in `appsettings.Development.json` and `.harness/secrets.json`, both gitignored, and
never in `workspace-info.json`. Every checkpoint scans the staged diff for them and the license's
opening characters before it commits.

## Function names that differ from the plan

`scripts/CLAUDE.md` forbids plural nouns in function names, so the plan's `New-WorkspaceSecrets` is
**`New-WorkspaceSecret`** (with `Save-WorkspaceSecret` and `Read-WorkspaceSecret`).

## Dry-run verification log (integration, 2026-09-12)

Two `-DryRun` modes exist and both must stay green before a paid run:

| Command | What it proves | Result |
|---|---|---|
| `build.ps1 -DryRun -BuildResourcesPath fixtures/demo-3page -ManifestPath scripts/stubs/stages.dryrun.psd1 -SkipNpmInstall` | Every pipeline path with all content gates advisory: real step 01, four stub work packages in three groups, gates, static judge, checkpoint, `stage-02-green`, report, resume, cleanup. | pass, ~2.5 min, $0 |
| `build.ps1 -DryRun -BuildResourcesPath fixtures/demo-3page -Stage 02 -MaxFixAttempts 1 -SkipNpmInstall` (real `stages/stages.psd1`) | The blocking-gate path and the fix loop. A stub cannot satisfy the content gates, so the expected outcome is `fail` with exit code 1 after `static`, `build`, `codegen`, `unit` pass and `e2e-lint` blocks on the missing spec files. | fail as expected, ~2 min, $0 |

Bugs the second mode caught (all fixed in `d97a286`): a blocking node gate's result was a PSCustomObject handed to an
IDictionary parameter (advisory gates were converted first, so the first mode never hit it); an interrupted run left
the site process holding its handles; the `static` gate flagged documentation mentions of `dotnet run --urls` and
`--kxp-codegen` and treated the central Lucene `PackageVersion` pin as a package reference; `regen-models.ps1` ran
`dotnet run` from the workspace root instead of the web project. Regression tests: `scripts/tests/gate-dispatch.Tests.ps1`
and the two Lucene cases in `verify/gates/test/static.test.mjs`.

Exit codes of `build.ps1`: 0 pass, 1 a stage did not go green, 2 the harness itself errored.

### Rate-limit retries

A work package whose terminal state is `rate-limit` or `api-error` is retried up to `-RateLimitRetries` (default 3)
times after `-RateLimitBackoffMinutes` (default 5, 15, 30; the last value repeats), resuming its own Claude session
with a continuation note in front of the original brief (`evidence/<stage>/prompt-<wp>-retry<n>.md`,
`builder-<wp>-<n>.result.json`, journal event `wp-retry`). Retries are sequential on purpose. Exercise it for $0 with
`CLAUDE_STUB_MODE=ratelimit` (the stub fails a fresh `--session-id` run with a `rate_limit_event` and succeeds on
`--resume`): every package retries once and the run passes.

### Permissions in a headless workspace (learned from the first paid run, 2026-09-12)

- A project-level `.claude/settings.json` `permissions.allow` list is **ignored** in a workspace nobody has trusted
  interactively. In the first paid run every Bash, PowerShell and Management-MCP call was denied; the builder wrote a
  spec document and stopped. The builder now forwards the same list on the command line with `--allowedTools`
  (verified: `Bash(dotnet:*)`, `PowerShell(dotnet:*)` and the MCP server names `mcp__xperience-management-mcp`,
  `mcp__claude_ai_Kentico_Docs_MCP`, `mcp__playwright` all work that way). The settings file stays the single source.
- The PowerShell tool cannot run a script in a headless session: a nested `pwsh -File`, `& ./tools/x.ps1` and
  `./tools/x.ps1` are all refused ("Nested PowerShell process cannot be validated" / no approval surface). Workspace
  scripts are run through the Bash tool (`pwsh -File tools/Restart-Site.ps1`); the PowerShell tool is for read-only
  cmdlets. A `cd … &&` prefix needs its own rule and is denied by default; the working directory is already the
  workspace, so the guidance forbids the prefix.
- A denied call does not fail a session (`is_error` stays false). The builder records `permissionDenials`; one tool
  refused 3+ times or 5+ denials in total count as repeated. Repeated denials classify the session as `permission` only
  when it did not end cleanly (`terminal_reason` other than `completed`, `is_error`, exit code) or its result text reads
  as blocked ("nothing … could actually be executed", "no approval surface", "permission denied" …). A session the CLI
  closed as completed with a substantive result stays `completed` — paid run #3's content builder was denied six wait
  loops after finishing its work and had been mis-scored, which skipped the compose package and every fix attempt.
- A builder that reports hitting its budget in prose ("I've hit the session's USD budget ($18)") is `budget-exhausted`
  even when the CLI closed the session as completed with exit 0 — paid run #3's code package stopped at 17.87 of
  18 USD without ever running `dotnet build`, and had been recorded as completed.
- A work package that does not complete now stops its stage: dependent groups are skipped, gates run for the record,
  no judge or fix budget is spent.
