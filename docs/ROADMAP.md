# Roadmap

Approved 2026-10-20.

## Decisions
- The harness is ported from PowerShell to Node (TypeScript, erasable syntax, Node >= 22.18), Windows and macOS.
- Partner-facing skills ship as the `kentico-foundation-builder` plugin in the official KentiCopilot marketplace;
  the harness lives here and the skills call the `kfb` CLI.
- Inputs without HTML design pages get an agent-generated HTML reference; the design comparison then runs at minor
  severity and the design-token check stays a blocker.
- The POC (`Kentico/xbyk-foundation-poc`) is left untouched. Its ingest output is an input source and the
  like-for-like baseline; parity runs use a separate clone at `2e335ae`.

## Phases of the product
1. **Prepare**: any source (POC ingest run, sales agent CLI run, content-model JSON, markdown, Figma, an existing
   codebase, notes) is normalised into a versioned **foundation brief** with provenance per item.
2. **Ready**: a quality gate on the brief (schema, references, coverage, placeholder copy, owner confirmations for
   detected languages, second channel, content rights, form emails). A build refuses a stale or not-ready brief.
3. **Build**: compile the brief into `stage-spec.json` per stage, then provisioning and feature packs (stages), gates,
   judges, fixes and tags.

Feature packs replace the POC's `stages.psd1`; each declares its stages, gates, judges, inputs and the modes it
supports (`new-project`, `existing-project`, `add-channel`), so forms, marketing automation or commerce can be added
later without changing the core.

## Milestones
| M | Scope | Exit | State |
|---|---|---|---|
| M0 | Repository bootstrap: carried-over gates, design comparer, templates, agent resources, schema, fixtures; provenance ledger; CI | Gate tests green on Windows and macOS | done on Windows; macOS waits for the remote |
| M1 | Baseline clone of the POC, stub golden transcripts, `stages.psd1` converted to pack JSON | Normaliser self-test passes | done |
| M2 | Core libraries: templates, spec, Claude runner and result classification, journal and resume, pack loader | Ported tests green on both OSes | done (375 tests, Windows): Claude runner + Node stub; builder and judge argv equal the POC goldens |
| M3 | Pipeline, Node Claude stub, judges, fix loop, checkpoint, resume, revise, report | Stub parity with the POC | done 2026-10-20: all five scenarios equal end to end on Windows |
| M4 | Provisioning (step 01), PowerShell gates ported to Node, SQL adapter, workspace tools | Real $0 dry run on both OSes; gate replay matches | Windows done: real $0 dry runs, integration test, T2 replay (13/13 gates equal on koukovistas, parity/reports/t2-koukovistas-2026-10-20.md); left: macOS |
| M5 | Real parity runs on koukovistas | Parity report committed | done 2026-10-21: owner accepted R2 (6/7; harness at parity, red outcome = builder variance on one page), parity/reports/r2-koukovistas-2026-10-21.md |
| M6 | Brief, deterministic adapters, compile, readiness, confirmations, content-model loop | A POC run imported as a brief compiles to identical stage specs | done 2026-10-21 (part 1 brief/readiness, part 2 compile + sales-cli/content-model/markdown adapters); `kfb model` (P2 loop, D-22/D-23) done 2026-10-21; left: R-10, real compile on a sales-cli crawl (its CSS-derived tokens have no `roles`, which write-site-profile.mjs needs) |
| M7 | Figma, codebase and notes inputs; reference generator | A Figma-only brief reaches a green stage 02 | |
| M8 | PowerShell-free workspace tools; real macOS run | Green stage 02 on a Mac | |
| M9 | KentiCopilot plugin, distribution, `kfb doctor` | Marketplace PR; clean-machine walkthrough | |
| M10 | `kfb adopt` and add-a-channel; partner pilot | One partner, one site, green on their machine | |

Forms are next (released 2026-10-22; see `docs/TODO.md`). Deferred: automation and commerce packs (shape reserved), remote builds, a UI, URL crawling in this tool,
real-run parity for stages 04-06.

## Input source notes
- **Sales agent CLI** (`an internal Kentico tool`, checked at `0e53fe9`, 2026-10-20). The
  September run layout (`.run/<ts>-<slug>/`, `discovery/pages/page-NNN/*`, `CONTENT-MODEL.json`, design spec) was
  removed on 2026-09-25 (`820e6e8`). A run now builds in the user's project directory with intermediates in
  `.scratch/`. The `crawl` CLI writes `crawl/{crawl.json, archive/**/page.html + rendered.html + render.png +
  metadata.json + layout.json + interactions.json, assets/ + assets-map.json, mirror/<host>/, reconstruction/}`.
  The content model is a Markdown document from the `content-modeling` skill; there is no JSON model, no design-token
  file, no computed styles and no per-page copy file. The M6 `sales-cli` adapter therefore: serves `mirror/` +
  `rendered.html` as a captured reference, extracts copy from `rendered.html`, derives tokens from the mirrored CSS,
  rebuilds the sitemap from the archive tree and `metadata.json`, and parses the Markdown model (or re-runs the P2
  loop with it as evidence). It must skip `appsettings*.json`, `.xbyk/**` and DB backups (secrets, licence key).

## Owner decisions (2026-10-20, second round)
- Open source under MIT, matching the KentiCopilot repository conventions. CODEOWNERS: the DevEx team.
- Local git only for now; the GitHub remote comes later (2026-10-22: pushed to https://github.com/akoukovistas/xbyk-foundation-harness). Until then the macOS half of M0's exit criterion is checked
  on a Mac by hand or waits for the remote.
- 2026-11-29: a community project owned by its author (MIT, not supported by Kentico), public at
  https://github.com/akoukovistas/xbyk-foundation-harness; package `xbyk-foundation-harness`, CLI `kfb`, plugin
  `kentico-foundation-builder`.
- `sourceUrl` becomes optional in stage-spec v2 (Figma or codebase-only briefs have none).
- The first real build uses a fresh POC URL ingest run as its input.

## Still open
- Whether a Kentico license may be stored as a CI secret for a real provisioning job.
- A sample of the Content Modeling MCP output; the canonical feedback MCP URL.

## Port follow-ups found during parity (fix after real-run parity, M5)
Done 2026-10-21 (rows in `parity/KNOWN-POC-DIFFERENCES.md`; T1 and the real-run `record-node.ts` comparisons apply them
through `tools/parity/known-differences.ts`):
- D-14 (owner decision 2026-10-21): a gate pass collects the blockers of every gate that can run and hands them all to one
  fix pass. Gates declare `needs` in their pack (runtime gates need `boot`, `boot`/`codegen`/`unit`/`ci-store` need
  `build`); a gate whose needed gate failed is recorded as skipped, not passed, and the fix brief names it.
- D-15: run.json records the selected stages, languages, second channel, profile, fix attempts and run budget at build
  start; `kfb resume` defaults to them; a resume keeps createdAt and appends to `resumedAt`.
- D-02: the compose-pages prompts list the real pages; the POC rendering stays available (`pocHashtableVariants: true`)
  for the golden-prompt test.
- D-16: the gates' file walk skips `claude-local-artifacts/`.
- D-17: preflight blocks when the design comparer's Playwright or its Chromium is missing.
- D-18: dry runs do not warn about missing transcripts for stub sessions.
- D-19: gate reproduce commands name `node gates/<gate>.mjs`.

Still open from this list:
- Static gate: skip gitignored paths in general (POC #11), not just the named folders.
- ~~`kfb doctor` (preflight as its own command).~~ Done 2026-10-21: `kfb doctor [--fix] [--probe] [--json]` (plan section 8 checks).
- Gate reproduce commands could name `kfb gate --gate <id>` instead of the gate script.
- The workspace's `scripts/verify.ps1` still stops at the first failed gate unless `-ContinueOnFailure` (POC
  behaviour, kept).

Done 2026-10-21 after R2: D-20 `kfb gate`, which the workspace's `scripts/verify.ps1` now calls (in R2 it called the
POC's missing `scripts/Invoke-StageGate.ps1`, so builders could not self-verify); D-21 `kfb resume` keeps a recorded
dry run.

## Agent-interface gaps found while drafting the plugin (2026-10-21)
The `kentico-foundation-builder` plugin draft (KentiCopilot repo, local branch `feature/kentico-foundation-builder`)
worked around these; closed 2026-10-22 except the last (contracts in each command's `--help`; every new or changed
command has `--json` with `schemaVersion` and documented exit codes; the plugin's `kfb.md` and `detached-runs.md` use them):
- ~~`kfb build --detach` and `kfb status [--json]`~~ Done: `kfb build|resume --detach [--json]` re-launches the same
  command outside the caller's process tree and returns `{runId, runDir, logPath, recordPath, pid, ...}` at once; output
  goes to `<runDir>/detached/<command>-<stamp>.log`, pid and exit code to `<stamp>.json`. Windows uses a one-shot
  scheduled task (InteractiveToken, battery-proof, no time limit, deleted once the child starts), POSIX a `setsid`
  spawn; `KFB_DETACH_LAUNCHER=spawn` is the Windows fallback. Why a scheduled task: the POC lost builds started with
  Start-Process from a tool call when the session ended (2026-09-13, 2026-10-16) while scheduled-task launches
  survived; a `detached: true` spawn stays in the caller's job (its parent chain is the caller's), the task's runs under
  svchost (Task Scheduler); WMI `Win32_Process.Create` was denied on the POC machine; deleting the task registration
  does not stop the running instance (checked on Windows 11 26200). Header of `src/cli/detach.ts`.
  `kfb status [<runDir>|<workspace>|--latest] [--json] [--follow]` reports state (running, interrupted via heartbeat
  staleness plus process liveness, pass, fail, error), the current stage and work packages, per-stage outcome, fix
  attempts, gate first and last pass, judge verdicts, rate-limit waits with their resume time, notional spend and the
  last event; `--follow` streams the journal as JSON lines until run-end or interruption (`src/status/status.ts`).
- ~~`--json` for `prepare` and `compile`.~~ Done (`kind` `kfb-prepare` and `kfb-compile`; progress on stderr).
- ~~A runs root outside the package.~~ Done: `--runs-root`, then `KFB_RUNS_ROOT`, then `<tool>/runs` in a git checkout,
  else `%LOCALAPPDATA%\kfb\runs` (Windows) or `$XDG_DATA_HOME|~/.local/share/kfb/runs`; build, resume, status and
  `tools/parity/record-node.ts` share `src/core/runs-root.ts`.
- ~~A command to resolve brief conflicts.~~ Done: `kfb resolve --brief <dir> --conflict <id> --keep <n|text|source-id>
  [--note] [--by] [--edited] [--json]` records `resolvedBy`, `resolvedAt`, `kept` and `note` in `readiness/CONFLICTS.json`
  (R-11 then lists the conflict as resolved); a page copy or file conflict is applied by swapping in the alternate copy,
  any other kept value must be edited in first and confirmed with `--edited`.
- `kfb package` (handover) and `kfb generate-references` (M7); `kfb compile --detach` for long decomposed compiles
  (the plugin runs compile in the foreground or asks the user to run it meanwhile).
