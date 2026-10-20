# T2 parity: stage-02 gates on the green koukovistas workspace (2026-10-20)

**Result: the Node gate dispatcher and the ported built-in gates give the same verdicts as the POC on all 13 stage-02
gates.** Both also equal the gate results the real POC run recorded when it turned this workspace green. No Claude
quota was used.

## What was compared

| | |
|---|---|
| Workspace | Green POC workspace from the koukovistas run of 2026-10-17 (tags `stage-01/02/05/06-green`), copied to a throwaway folder and checked out at `stage-02-green` |
| Database | The workspace's own stage-02 checkpoint backup (`.harness/backups/*-stage-02.bak`), restored into a new LocalDB database through `src/platform/sql` (`runSql`, the `kfb-sql.cs` client) |
| Spec | The run's recorded `evidence/02-brochure_site/stage-spec.resolved.json`, re-resolved for the copy's origins with `src/spec/resolve.ts` |
| (a) POC | `pwsh -File C:\repos\poc-baseline\scripts\Invoke-StageGate.ps1` at `2e335ae`, called the way `Invoke-GateSet` calls it: the sequential gates in process with `-EnvironmentVariable @{ MANAGEMENT_API_SECRET }`, then e2e, a11y, design and chrome as concurrent `pwsh -File` processes. The site was started first with the POC's `Start-Site` (`scripts/modules/site.psm1`), as `Invoke-StagePipeline.ps1` does after the last work-package group |
| (b) Node | `src/pipeline/gates.ts` `runGateSet` -> `runGate`, the pack set from `loadPackSet()`, built-in gates through `loadWorkspaceSide().runBuiltinGate`, node gates from `gates/`. The site was started first with `src/workspace/site.ts` `startSite`, as `src/pipeline/stage.ts` does. `splitGateOrder` gave the same sequential/parallel split as the POC's `$concurrentGates` |
| Recorded | `runs/20261017-160019-koukovistas/evidence/02-brochure_site/gates/gate-*.json` from the real run |

Both passes ran one after the other against the same copy; the copy was clean (`git status`) and the site stopped
between them. Neither pass short-circuited on a failure (each sequential gate ran as its own one-gate set), so every
gate has a result in each pass; none failed. Comparison as `tools/parity/normalise.ts` does it: `passed`,
`minor ?? false`, and the sorted multiset of each finding's `requirement` and `severity`.

## Per-gate result

| Gate | (a) POC dispatcher | (b) Node | Recorded real run | a = b | = recorded |
|---|---|---|---|---|---|
| static | pass | pass | pass | yes | yes |
| build | pass | pass | pass | yes | yes |
| codegen | pass | pass | pass | yes | yes |
| unit | pass | pass | pass | yes | yes |
| e2e-lint | pass | pass | pass | yes | yes |
| ci-store | pass | pass | pass | yes | yes |
| ci-xml | pass | pass | pass | yes | yes |
| boot | pass | pass | pass | yes | yes |
| smoke | pass | pass | pass | yes | yes |
| e2e | pass | pass | pass | yes | yes |
| a11y | pass | pass | pass | yes | yes |
| design | pass, 2 minor | pass, 2 minor | pass, 2 minor | yes | yes |
| chrome | pass | pass | pass | yes | yes |

The two design findings are the same in all three: minor "Style deltas against the design are reviewed" and minor
"The compiled stylesheet carries the design's typography, palette and container width". Their evidence has the same
shape in all three (16 lines and 2 lines).

Beyond verdicts:
- e2e ran the same 199 tests in all three (POC pass: 198 passed plus 1 flaky; Node pass: 199 passed). a11y ran
  the same 36 (Node pass: 34 passed plus 2 flaky). The flaky tests passed on the gate's own `--retries=1`. They are
  test flakes against a live site, not a harness difference.
- chrome actually probed in every run (it did not skip for want of a reference).
- The Node pass wrote one `gate` journal event per sequential gate (9) and none for the concurrent set, as the POC
  does.

## Differences found, and why

| Difference | Verdict impact | Classification |
|---|---|---|
| e2e and a11y `command` reads `npm run ...` in Node, `cmd.exe /d /s /c npm run ...` in the POC | none | Known: **D-11** (and D-06) |
| Node passes `MANAGEMENT_API_SECRET` to the concurrent gates (e2e, a11y, design, chrome). The POC does not: `Invoke-GateSet -Concurrent` starts `pwsh -File Invoke-StageGate.ps1` without `-EnvironmentVariable` (a hashtable cannot cross `-File`), and nothing sets the variable in the harness's own environment. The sequential path does pass it. | none here (this workspace's Playwright suites do not read the variable) | POC defect, not in `KNOWN-POC-DIFFERENCES.md`. The Node behaviour is the intended one. Proposed as D-13 (see below) |
| Wall-clock times (for example, chrome took 15 s in pass a and about 2 min in pass b) | none | Environment: the four gates run concurrently against one site, and the machine was also running another build |

There was no verdict difference between (a) and (b), so no port bug was found and the port is unchanged.

### Environment issues met on the way (not parity differences)

1. **First POC pass: static failed** (blocker "The Lucene package reference and the AddKenticoLucene call exist
   together"). The cause was a scratch project `claude-local-artifacts/apidump/ApiDump.csproj` that a stage-05 agent
   left in the gitignored scratch folder. A copy of the stage-06 workspace carries it; the workspace at stage-02 time
   did not. Files in `claude-local-artifacts/` newer than the `stage-02-green` commit were removed and both passes
   were rerun from that state. This also exposes a POC gate defect (below).
2. **First POC pass: design failed** (blocker "Every archetype representative matches its design with no high-severity
   content or serving finding", evidence "Playwright is not installed"). `C:\repos\poc-baseline\verify\design-validation`
   has no `node_modules`: the clone never ran the README's `npm ci` step. The baseline clone is read-only for this
   work, so pass (a) used the baseline dispatcher with `-RepositoryRoot` pointing at a private copy of the baseline's
   `verify/` tree, with `npm ci` run in it (same `package-lock.json` as `vendor/design-validation`). The dispatcher,
   manifest and PowerShell modules still came from the baseline clone.
3. The copy needed changes the real workspace never had: new ports in the 10 tracked files that name them (committed
   in the copy, so ci-store's `git status` stays clean), the CI repository's `WebsiteChannelDomain` and the restored
   database's `CMS_WebsiteChannel.WebsiteChannelDomain` moved to the new port, and the connection strings renamed to
   the new database. `build_resources` was a real copy of the run's stage-02 inputs instead of a junction, so no gate
   could write into the POC run folder.

## POC defects found (not fixed; the POC stays as it is)

- **Concurrent gates run without the management secret.** `scripts/Invoke-StagePipeline.ps1`, `Invoke-GateSet`: the
  `-Concurrent` branch builds `pwsh -File Invoke-StageGate.ps1` arguments with no `-EnvironmentVariable`, unlike the
  sequential branch (`$gateArguments['EnvironmentVariable'] = @{ MANAGEMENT_API_SECRET = ... }`). So e2e and a11y
  (`Invoke-NpmScriptGate -EnvironmentVariable`) and the design and chrome node gates never see `MANAGEMENT_API_SECRET`.
  A Playwright suite that calls the management API would fail only when run as a gate. Suggested entry for
  `KNOWN-POC-DIFFERENCES.md`: **D-13**: POC passes no `MANAGEMENT_API_SECRET` to the concurrent gates; Node passes it
  to every gate (`runGateSet`).
- **The static gate scans gitignored agent scratch.** `verify/gates/lib/fs.mjs` `DEFAULT_SKIP` skips `node_modules`,
  `bin`, `obj`, `.git`, `.vs`, `.harness`, `playwright-report` and `test-results`, but not `claude-local-artifacts/`.
  The workspace's CLAUDE.md sends agents there for scratch work, and it is gitignored. So a throwaway `.csproj` there
  (here, a stage-05 API-dump project that referenced `Kentico.Xperience.Lucene`) fails `lucene-registration` as a
  blocker, although it is not in the solution. The same applies to every other `sourceFiles`/`walkFiles` check in
  `static.mjs`. The port's `gates/` are byte-identical carry-overs, so the port inherits this. Fixing it would be a new
  D-entry.
- **No preflight for the design comparer's dependencies.** README step `cd verify/design-validation; npm ci` is not
  checked by `scripts/Test-Environment.ps1`. Without it, `design.mjs` reports the missing Playwright as a stage
  **blocker** ("the comparer could not run ... Playwright is not installed"), which sends a builder into a fix loop
  that it cannot fix from the workspace. The `C:\repos\poc-baseline` clone is in exactly this state.

## Cleanup

The copy's site was stopped and no listener remained on its ports. The restored database was dropped and its data
files were removed. The copy, the private POC gate root and the scratch evidence folder were deleted.
