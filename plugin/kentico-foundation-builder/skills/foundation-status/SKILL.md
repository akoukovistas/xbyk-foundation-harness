---
name: "foundation-status"
description: "Reports the progress of a running or finished Kentico foundation build with kfb status: current stage and work package, gates and judges so far, fix passes, rate-limit waits, green stages, and whether the run is running, interrupted, or finished. Use when the user asks how a foundation build is going, whether it is stuck, or what happened to it."
argument-hint: "[run-folder-or-workspace?]"
compatibility: "Requires the kfb foundation tool (KFB_HOME)."
---

# Foundation build status

Read `../_shared/references/kfb.md` and `../_shared/references/detached-runs.md` first.

## Find the run

In this order: the run folder or workspace the user names; the `runDir` recorded earlier in this conversation (from `kfb build --detach --json`); otherwise `--latest`, the most recently active run under the runs root. `kfb status` accepts a run folder or a workspace.

## Steps

1. **Get the status.**

   ```text
   kfb status "{runDir-or-workspace}" --json
   kfb status --latest --json
   ```

   Exit 2 means no run was found (read `error`); exit 0 means `state` and the rest are filled in.

2. **Read it.** `state` (`running`, `interrupted`, `pass`, `fail`, `error`); `current` (stage, work packages, activity); each stage's `outcome`, `fixAttempts`, the failing gates of `gates.lastPass` (and of `gates.firstPass` when the owner asks what the fixes fixed), the latest judge verdicts; active `rateLimitWaits` with `resumesAt`; `spentUsdNotional`; `failureReason`.

3. **Finished?** `state` `pass`, `fail`, or `error`: hand over to `foundation-results` (`buildResult` and `report` name the files).

## Decision points for the human

- An interrupted run (`state: interrupted`): whether to resume it (`foundation-build`, resume section). Do not resume on your own.

## Report back

One status line (running, waiting for a usage limit until `resumesAt`, interrupted, or finished with its outcome), then a short table of stages with outcome, fix passes, and failing gates, the current activity, anything interrupted, the spend (an estimate), and the run folder. Keep it brief; the user can ask for detail.

## Failure handling

- `state: error` with `detached.exitCode` set and no stages: the build was refused or failed preflight before it started; read the end of `detached.logPath` for the reason.
- `state: running` with `heartbeat.stale: true`: the process is alive but silent, usually a machine that slept; check again later rather than resuming.
- `kfb status` not listed by `kfb help` (an older tool): tell the user to update the tool clone.
