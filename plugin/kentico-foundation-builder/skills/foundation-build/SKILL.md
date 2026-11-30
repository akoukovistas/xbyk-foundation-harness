---
name: "foundation-build"
description: "Compiles a ready Kentico foundation brief into stage specs (kfb compile) and starts the autonomous build (kfb build --brief) detached, so it provisions the Xperience project and database and builds, gates, judges, fixes, and tags each stage while the session is free; also resumes an interrupted build. Use when readiness says the brief is ready and the owner wants to build, or to continue a stopped build."
argument-hint: "[brief-folder] [stage?]"
compatibility: "Requires the kfb foundation tool (KFB_HOME), a clean foundation-doctor report, an Xperience licence file (XBYK_LICENSE_FILE), and Claude Code with the Kentico Docs MCP for the builders."
---

# Build a foundation project

The build is hands-off once started: step 01 provisions the project and database, then each stage (`kfb packs list` shows them: brochure site, localization, second channel, integrations, admin localization) runs builders, deterministic gates, independent judges, and up to the configured number of fix passes, and commits and tags every green stage (`stage-NN-green`). Read `../_shared/references/kfb.md` and `../_shared/references/detached-runs.md` first.

## Prerequisites

- `foundation-doctor` reports no blockers in this session.
- `kfb ready --brief "{brief}" --json` returns `ready` or `ready-with-warnings` for the current brief (otherwise run `foundation-brief-review`).
- `XBYK_LICENSE_FILE` points at the licence file, or the user gives its path for `--license`.

## Steps

1. **Preview the stage plan.** It writes nothing and starts no session:

   ```text
   kfb compile --brief "{brief}" --preview
   ```

   It lists the reasoning phases (design conventions, spec writer, per-stage deltas) that would run or reuse a cached answer. It can't list each stage's routes and checks yet: those exist once the spec writer has answered, so on a first compile the stage list says so. Show the owner the phases and which stages the brief enables (`kfb packs list`), then compile; the compile's own output lists every stage with its routes, design files and checks before anything is built. Stages for languages or a second channel run only when the owner confirmed them.

2. **Compile.** For a precompiled brief (a POC run in passthrough mode) this only re-checks the stages and finishes quickly. Otherwise it runs the reasoning phases as headless Claude sessions, which can take tens of minutes and spends model usage; see the Compile section of `../_shared/references/detached-runs.md` for how to run it. Run `kfb compile --brief "{brief}" --json`: exit 0 returns `kind: "kfb-compile"` with the stage plan and `next`; the record is in `compiled/COMPILED.json`.

3. **Agree the run options** with the owner. Keep to the defaults unless there is a reason:

   | Option | Use |
   |---|---|
   | `--stage {NN}` (repeatable) | Build only some stages, for example `--stage 02` for the brochure site first |
   | `--max-run-budget-usd {n}` | Hard spending cap for the run; the default is the pack set's run cap (`kfb packs list` shows it, and warns when the stage ceilings add up to more) |
   | `--dry-run` | Exercise the pipeline with the Claude stub at no model cost. Only for a brief compiled from samples, or to test the machine. A dry-run workspace can never be resumed into real sessions |
   | `--license {path}` | When `XBYK_LICENSE_FILE` is not set |
   | `--workspace-root {dir}` | Keep paths short on Windows |

   Do not pass `--languages` or `--second-channel`: the build takes them from the owner's confirmations in the brief. Do not pass `--ignore-preflight` unless the owner accepts the named risk.

4. **Start the build detached**: `kfb build --brief "{brief}" [options] --detach --json`, as described in `../_shared/references/detached-runs.md`. It returns at once with `runId`, `runDir`, `logPath`, and `pid`; a refusal (exit 1 or 2) started nothing and says why in `error`.

5. **Tell the user how to follow it**, then stop working on it in this turn: the run folder, the log file, the process id, and that `foundation-status` reports progress whenever asked. If the assistant can repeat a prompt on a schedule, offer to check every 10 to 15 minutes.

## Resume or revise

- **Interrupted** (killed, machine restarted, budget hit, a stage not green that the owner wants retried): run `kfb resume "{workspace}" --detach --json`. It keeps the run's recorded stages, scope, budget, and dry-run setting; an option given to the resume wins for the next one.
- **Revise a green stage** with the owner's feedback: write their revision brief to a file, then `kfb resume "{workspace}" --stage {NN} --revise-brief "{file}" --detach --json`. Exactly one stage.

## Decision points for the human

- Go-ahead after the preview, the stage selection, and the budget cap.
- Whether to resume or revise after a failed or finished run.

## Report back

The stage plan, the options used, the run id and folder, the log paths, the process id, and how to check progress.

## Failure handling

- A compile phase fails its check (for example "the design-conventions skill fails its check"): the session already got two corrections. An answer that fails is never cached, so running `kfb compile` again asks afresh; `--fresh` also discards answers that passed. If it fails the same way twice, offer `foundation-report-issue`.

- `refused: the readiness verdict is stale` or `the brief is not compiled` or `the brief changed since it was compiled`: run `foundation-brief-review`, then compile again.
- `the brief was compiled from sample responses`: compile again without `--dry-run`, or build with `--dry-run`.
- Preflight blocks (`[BLOCK]` lines in the logs, each with its remedy; the checks are also in `{runDir}/environment.json`): run `foundation-doctor`, fix, start again. Nothing was provisioned yet.
- Exit 2 (harness error): report the message and the log path; do not retry in a loop.
- Provisioning fails on the Xperience release (a package restore error such as NU1109 or NU1605 in `.harness/build.log`): a new build always takes the latest stable Xperience, and the harness must keep up with it. Don't build on an older version with `--xperience-version` to get past it; that is the owner's call. Offer `foundation-report-issue` with the error, and tell the owner the build is blocked until the harness is fixed.
