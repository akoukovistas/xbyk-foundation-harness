# The `kfb` CLI: how every foundation skill calls it

The foundation tool (`kfb`, repository `akoukovistas/xperience-community-foundation-harness`) does the work. The skills decide what to run, in which order, and what to ask the human. Never re-implement a `kfb` step by hand-editing its output files.

## Locate the tool

Resolve the command once per session and reuse it:

1. **`KFB_HOME` is set**: `KFB_HOME` points at a clone of the tool repository on which `npm install` and `npm --prefix vendor/design-validation ci` have run. The command is:

   ```text
   node "{KFB_HOME}/bin/kfb.mjs" <command> [options]
   ```

2. **`KFB_HOME` is not set**: stop and tell the user to clone https://github.com/akoukovistas/xperience-community-foundation-harness, run `npm install` and `npm --prefix vendor/design-validation ci` in it, set `KFB_HOME` to the clone, and restart the assistant so the variable is visible.

Check it resolves with `kfb version` (prints the version, exit 0). In every skill, `kfb` below means the resolved command.

## Where runs and workspaces live

Run evidence (`<runs root>/<runId>/`) goes to the first of: `--runs-root <dir>`, the `KFB_RUNS_ROOT` variable, `{KFB_HOME}/runs` when the tool is a git clone, otherwise a per-user folder (`%LOCALAPPDATA%\kfb\runs` on Windows, `$XDG_DATA_HOME/kfb/runs` or `~/.local/share/kfb/runs` elsewhere). `kfb build`, `kfb resume` and `kfb status --latest` resolve it the same way, so you never need to compute it: take the run folder from the `runDir` that `--detach --json` or `kfb status --json` returns. Workspaces are created under `C:\xbyk-builds` on Windows and `~/xbyk-builds` elsewhere unless `--workspace-root` is given.

## Commands

| Command | What it does | Machine-readable output |
|---|---|---|
| `kfb doctor [--fix] [--probe] --json` | Checks the machine is ready for a build (the build's own preflight) | `--json`: the doctor report |
| `kfb init <brief> --brand <name> --prefix <Prefix> [--source-url <url>] [--primary-language <culture>]` | Creates an empty brief in a new or empty folder | none; exit code |
| `kfb prepare --brief <brief> --source <kind>:<path> [...] [--mode passthrough\|decompose] --json` | Imports sources: `staged` (an agent's staging folder, `docs/STAGING.md`), `crawl` (`docs/CRAWL-FORMAT.md`), `ingest`, `content-model`, `markdown`, `poc-run` | `--json`: `kfb-prepare` (per source: id, stages, counts, conflicts added and unresolved, follow-up steps, warnings) |
| `kfb model --brief <brief> [--verify-only] --json` | Proposes or verifies the content model | `--json`: `kfb-model` |
| `kfb ready --brief <brief> --json` | Readiness gate; writes `readiness/READINESS.json` and `.md` | `--json`: the readiness report |
| `kfb resolve --brief <brief> --conflict <id> --keep <n\|source-id> [--note ...] [--by ...] [--edited] --json` | Records the owner's choice for one source conflict (readiness R-11) | `--json`: `kfb-resolve` |
| `kfb confirm --brief <brief> [--languages ...] [--second-channel ...] [--placeholders accept] [--note ...]` | Records the owner's scope answer in `scope/scope.json` | none; exit code |
| `kfb compile --brief <brief> [--preview] --json` | Turns a ready brief into stage specs (`compiled/stages`) | `--json`: `kfb-compile` (stage plan, phases, cost, `next`) |
| `kfb build --brief <brief> [options] --detach --json` | Provisions the project and builds the stages, in a process that outlives the session | `--detach --json`: `kfb-detach` (`runId`, `runDir`, `logPath`, `pid`) |
| `kfb resume <workspace> [options] --detach --json` | Continues an interrupted build, or revises one green stage | as `build` |
| `kfb status [<runDir>\|<workspace>\|--latest] --json [--follow]` | State, current stage and work package, gates, judges, fixes, rate-limit waits, spend | `--json`: `kfb-status`; `--follow`: JSON lines until the run ends |
| `kfb gate --workspace <workspace> [--gate <id,...>] --json` | Runs the active stage's gates as the build does | `--json`: gate summary |
| `kfb packs list` / `kfb packs validate` | Lists or validates the feature packs (stages) | none |

Every command's `--help` prints its full output contract and exit codes; read it when you need a field not described here. Planned, not in the tool yet: `kfb package` and `kfb compile --detach`. Figma, codebases in any technology and notes are not source kinds: the agent discovers them and imports a staging folder with `--source staged:`. Never call a command `kfb help` does not list.

Always pass `--json` where the command accepts it and parse the JSON; do not scrape the human output. In `--json` mode stdout carries exactly one object (or, for `status --follow`, one object per line) and every other line goes to stderr. Each object has `schemaVersion` (1 today; a new number means a field changed meaning or went away), `kind` (`kfb-prepare`, `kfb-compile`, `kfb-resolve`, `kfb-detach`, `kfb-status`, ...), `exitCode`, and `error` (null on success, the message otherwise). A failure keeps the same shape, so read `error` first.

### `kfb-detach` (build and resume with `--detach --json`)

`{ schemaVersion, kind: "kfb-detach", command: "build"|"resume", runId, runDir, logPath, recordPath, pid, launcherPid, launcher: "scheduled-task"|"spawn", taskName, exitCode, error }`. `pid` is the kfb process doing the work. See `detached-runs.md`.

### `kfb-status`

`state` is `running`, `interrupted` (no `run-end`, stale heartbeat and no live process: resume it), `pass`, `fail` or `error`. Also: `projectName`, `dryRun`, `workspacePath`, `segments` (1 + the number of resumes), `failureReason`, `current` (`stageId`, `workPackageIds`, `activity`: `starting`, `provisioning`, `building`, `gates`, `judging`, `fixing`, `waiting-rate-limit`, ...), `stages[]` (`stageId`, `outcome`, `fixAttempts`, `costUsd`, `gates.firstPass[]` and `gates.lastPass[]` with `gate`, `passed`, `blockerCount`, `skipped`, `judges[]` with `kind`, `attempt`, `verdict`, `blockerCount`, `workPackages[]`), `rateLimitWaits[]` (`stageId`, `workPackageId`, `reason`, `resumesAt`, `active`), `spentUsdNotional` (a list-price estimate, not a bill), `lastEvent`, `heartbeat` (`lastAt`, `ageSeconds`, `stale`), `process` (`pid`, `alive`), `detached` (`logPath`, `exitCode`), `buildResult`, `report`.

### `kfb-resolve`

`{ conflictId, topic, kept: { index, option }, applied: { action: "none"|"swapped-alternate"|"edited-by-caller", file, alternate }, resolution, resolvedBy, resolvedAt, unresolved: [ids], next }`.

## Exit codes

| Code | Meaning |
|---|---|
| 0 | OK (ready, every gate passed, every stage green, a conflict resolved, a detached run started, a status reported) |
| 1 | Not ready, a gate failed, a stage is not green, or a refusal (stale or not-ready brief, a conflict already resolved or needing `--edited`); `status --follow`: the run ended fail or error, or was interrupted |
| 2 | Harness or usage error (including a detached run that could not start, or no run found): read `error`, fix the invocation or the environment, never retry blindly |

## The brief

A brief is a folder. The tool writes it; the human may edit the prose and data files, after which the readiness verdict is stale and `kfb ready` must run again.

| Path | Holds |
|---|---|
| `brief.json` | Manifest: project (brand, prefix, slug, sourceUrl, primaryLanguage), sources, section status, readiness verdict |
| `sources/SOURCES.json`, `sources/<id>/` | Read-only copies of each imported source, with adapter and version; `sources/<id>/alternates/` keeps the other copy of a conflict |
| `scope/scope.json` | Languages, second channel, placeholder policy, `confirmations[]` (written only by `kfb confirm`) |
| `scope/instructions.md` | Custom instructions; `## pack:<id>` or `## stage:<id>` sections apply to one pack or stage |
| `sitemap/routes.json`, `sitemap/navigation.json` | Routes per culture, menus |
| `design/tokens.json`, `design/archetypes.json`, `design/reference/`, `design/assets/`, `design/ASSET-MANIFEST.json` | Design tokens, page archetypes with their reference page, captured or generated reference HTML, assets |
| `content-model/model.json`, `content-model/docs/*.md` | Content model and its written explanation |
| `content/pages/<pageKey>/<culture>.md` | Verbatim page copy with front matter |
| `readiness/READINESS.json`, `readiness/READINESS.md`, `readiness/CONFLICTS.json` | Readiness verdict and findings; conflicts between sources (resolutions written only by `kfb resolve`) |
| `compiled/` | Written by `kfb compile` only; never edit |

Every imported item carries provenance (`_prov`: source, method, confidence). Hand edits made with the owner count as high confidence.

## Rules every skill follows

- **The owner decides scope.** Never choose extra languages or a second channel for them, and never run `kfb confirm` without the human's answer in this conversation. Ask only about what was detected or what readiness lists under "You must decide". When nothing was detected there is nothing to ask.
- **The owner settles conflicts.** Run `kfb resolve` only with the owner's answer in this conversation, and pass their words as `--note`. Never edit `readiness/CONFLICTS.json` by hand.
- **Restart after installing.** MCP servers, plugins, and environment variables load when the assistant session starts. After installing or registering any of them, tell the user to restart the assistant and stop; do not continue in the same session.
- **Long runs are detached.** `kfb build` and `kfb resume` run for hours: always start them with `--detach --json` and follow them with `kfb status` (see `detached-runs.md`). A non-preview `kfb compile` can take tens of minutes; `detached-runs.md` covers it too.
- **Secrets stay put.** The licence is passed by path (`--license` or `XBYK_LICENSE_FILE`). Generated secrets live in the workspace's `.harness/secrets.json`; point the user at the file, never print its values.
- **Report harness defects.** A harness error (exit 2 that `--help` says should work), a crash, a gate or judge blocking something demonstrably correct, or a skill that is wrong: run `foundation-report-issue` (after the user agrees). Not for Xperience product bugs or problems with the user's own inputs.
- **Report the evidence path.** Every report back names the brief folder, run folder, or workspace the claim came from.
