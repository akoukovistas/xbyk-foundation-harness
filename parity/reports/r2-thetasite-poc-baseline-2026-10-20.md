# R2 reference: POC baseline stage 02 on thetasite (2026-10-20)

The POC half of the real-run parity comparison (tier R2). The Node half runs on the same input in a separate usage
window; the parity criteria are in `parity/README.md` and `docs/ROADMAP.md`.

| | |
|---|---|
| Harness | POC baseline clone at `2e335ae` (`C:\repos\poc-baseline`) |
| Input | POC URL ingest of https://thetasite.example/, run `20261020-085555-thetasite-example`, stage `02-brochure_site` |
| Claude Code | 2.1.304, builders opus/high, judges opus/medium |
| Run | `runs/20261020-131809-thetasite` (in the baseline clone) |
| Outcome | **pass**, `stage-02-green`, 1 fix pass, static and runtime judges pass |
| Stage wall time | 7747 s (2 h 09 min) from stage start to checkpoint |
| Stage cost (notional, list price) | 83.65 USD; run total 85.69 USD |
| Tokens (all work packages and the fix, incl. cache reads) | 204.8 M |

Step 01 is excluded from the comparison: it overlapped a T2 gate replay on the same machine and its dotnet build took
94 minutes instead of about 2.

| Work package | Outcome | Seconds | USD | Tokens |
|---|---|---:|---:|---:|
| 02.1 model | completed | 1297 | 5.96 | 12,254,520 |
| 02.2 code | completed | 4045 | 45.93 | 132,218,861 |
| 02.3 content | completed | 1428 | 9.47 | 24,476,670 |
| 02.4-1 compose pages | completed | 380 | 2.11 | 4,106,473 |
| 02.4-2 compose pages | completed | 340 | 1.96 | 3,481,193 |
| 02.4-3 compose pages | completed | 502 | 2.69 | 5,501,435 |
| 02.5 compose | completed | 1340 | 7.49 | 20,846,050 |
| fix 1 (ci-store blocker) | completed | 106 | 8.02 | 1,906,835 |

Gates: the first pass blocked on ci-store (1 blocker); after fix 1 all sequential gates passed, then the concurrent
gates and both judges. The compose-pages prompts carried the POC's broken page list (D-02, POC #7) and every prompt
reached Claude in the console code page (D-07, POC #8); the Node run will differ in exactly those inputs unless it
runs in strict parity mode.
