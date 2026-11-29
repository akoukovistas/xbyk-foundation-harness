---
name: "foundation-results"
description: "Explains the outcome of a finished Kentico foundation build: reads BUILD-REPORT.md and build-result.json, walks through each stage's gate and judge evidence, re-runs gates with kfb gate on request, starts the generated site so the user can open it and sign in to the administration, and hands design follow-ups to the design-validation skill. Use when a foundation build has finished, or when the user asks what was built, why a stage is not green, or how to open the site."
argument-hint: "[run-folder-or-workspace?]"
compatibility: "Requires the kfb foundation tool (KFB_HOME) and the generated workspace. Starting the site uses the workspace's PowerShell 7.2+ scripts. kentico-web-development plugin for design follow-ups."
---

# Foundation results

Read `../_shared/references/kfb.md` first. Find the run as `foundation-status` does.

## Steps

1. **Read the report.** `{runDir}/BUILD-REPORT.md` is written for someone who was not there: outcome, stages attempted and green, duration, cost against the cap, workspace, evidence, per-stage results, downgrades, and what still needs a human. `{runDir}/build-result.json` has the same facts as data (`finalOutcome`, `failureReason`, `workspacePath`, `stages[]` with `outcome`). A dry run says so at the top: its results show that the pipeline works, not build quality.

2. **Per stage**, from `{runDir}/evidence/{stageId}/`:
   - `gates/gate-{id}.json`: each deterministic gate's findings with `requirement`, `severity`, `evidence`, and a `reproduce` command;
   - `judge-merged-{attempt}.json`: the judges' merged verdict for that attempt; `judge-{kind}-{attempt}.json` per judge;
   - builder records (`builder-*.result.json`) for what each work package did.
   Summarise blockers and what the fix passes changed; never paste whole files.

3. **Re-check on request.** To see the current state of the workspace's active stage (for example after a manual fix):

   ```text
   kfb gate --workspace "{workspace}" --json [--gate {id,...}]
   ```

   Report `passed`, and per gate `blockerCount`, `minorCount`, `skipped` with `skippedBecause`, and the findings. Exit 1 means a blocker or a skipped gate.

4. **Open the site.** In the workspace, `pwsh tools/Start-Site.ps1` starts the site on its recorded bindings and waits for the health endpoint (`pwsh tools/Get-SiteStatus.ps1` checks it, `pwsh tools/Stop-Site.ps1` stops it). The URLs are `origins` in `workspace-info.json`; the administration is at `{primary origin}/admin`, user `adminUserName` from the same file. The password is in the workspace's gitignored `.harness/secrets.json`: tell the user where it is; never print it. Never start the site with `dotnet run --urls`.

5. **Hand off follow-ups.**
   - Differences from the design: the `kentico-web-development` plugin's `design-validation` skill, with the brief's `design/reference/` pages as the design and the running site's primary origin as the live URL.
   - Content-model, widget, or retrieval changes: that plugin's `design-to-content`, `page-builder-widgets`, `page-builder-structure`, and `content-retrieval` skills, working in the workspace (a normal Xperience project and git repository).
   - Changes the owner wants rebuilt by the harness: a revision of one green stage (`foundation-build`, resume section).

## Decision points for the human

- Whether the result is accepted, or which stage to revise or resume.
- Whether to hand the project over (`foundation-handover`).

## Report back

Outcome and failure reason, each stage's outcome with its main gate and judge findings, downgrades and items needing a human, the workspace path and site URL, and recommended next steps.

## Failure handling

- No `build-result.json`: the run did not finish; use `foundation-status`.
- The site does not start: report the script's output and `pwsh tools/Get-SiteStatus.ps1`; check SQL Server is running. Do not change the workspace's configuration to make it start.
