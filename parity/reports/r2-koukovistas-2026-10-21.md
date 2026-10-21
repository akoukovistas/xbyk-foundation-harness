# R2 parity: 02-brochure_site

Generated 2026-10-21 by `tools/parity/compare-runs.ts`. Overall: **FAIL** (6/7 criteria).

| | POC | Node |
|---|---|---|
| Run | 20261020-131809-koukovistas | 20261021-102617-koukovistas |
| Harness commit | 2e335ae | 2efcb2a |
| Claude CLI (environment.json) | 2.1.304 (Claude Code) | 2.1.306 (Claude Code) |
| Stage outcome | green | failed |
| Stage wall time (s) | 7747.4 | 8917 |
| Fix passes | 1 | 2 |
| Builder sessions | 8 | 9 |
| Builder cost | $83.65 | $95.22 |
| Builder tokens | 204,792,037 | 204,380,953 |
| Resolved stage spec (sha256/12) | f341c832fade | f341c832fade |

## Criteria

| # | Criterion | Result | Detail |
|---|---|---|---|
| 1 | Rendered prompts and requirements.md byte-identical after normalisation | **PASS** | 8/8 identical |
| 2 | Claude argument vectors identical for the same work package | **PASS** | 8/8 identical; only in one run (not compared): fix2#2 (node only) |
| 3 | Node stage green, every gate passing, both judges pass | **FAIL** | outcome failed; gates 13/14 passed (failed: design); judges static missing, runtime missing |
| 4 | Fix passes <= POC + 1 | **PASS** | POC 1, Node 2 |
| 5 | Stage wall time <= 1.25 x POC (stage start to checkpoint) | **PASS** | POC 7747.4 s, Node 8917 s, ratio 1.151 |
| 6 | Total builder tokens within +-30 % | **PASS** | POC 204,792,037, Node 204,380,953, ratio 0.998 |
| 7 | No terminal state class in Node that the POC run did not have | **PASS** | POC {completed}, Node {completed} |

## Fairness notes

- Claude CLI versions differ: POC 2.1.304 (Claude Code), Node 2.1.306 (Claude Code).
- POC builders saw 106 rate-limit event(s); waits count against wall time.
- Node builders saw 108 rate-limit event(s); waits count against wall time.

## Work packages

| Session | Outcome POC / Node | Class POC / Node | Seconds POC / Node | Cost POC / Node | Tokens POC / Node | Tokens ratio |
|---|---|---|---|---|---|---|
| 02.1#1 | completed / completed | completed / completed | 1296.8 / 667.3 | $5.96 / $6.98 | 12,254,520 / 15,791,593 | 1.289 |
| 02.2#1 | completed / completed | completed / completed | 4044.6 / 3682.4 | $45.93 / $44.58 | 132,218,861 / 113,296,349 | 0.857 |
| 02.3#1 | completed / completed | completed / completed | 1428.4 / 986.4 | $9.47 / $9.99 | 24,476,670 / 27,620,471 | 1.128 |
| 02.4-1#1 | completed / completed | completed / completed | 379.7 / 715.6 | $2.11 / $3.74 | 4,106,473 / 7,828,870 | 1.906 |
| 02.4-2#1 | completed / completed | completed / completed | 339.8 / 299.6 | $1.96 / $1.64 | 3,481,193 / 2,901,825 | 0.834 |
| 02.4-3#1 | completed / completed | completed / completed | 501.8 / 405.2 | $2.69 / $2.71 | 5,501,435 / 5,273,416 | 0.959 |
| 02.5#1 | completed / completed | completed / completed | 1339.5 / 1780.9 | $7.49 / $12.21 | 20,846,050 / 28,757,174 | 1.380 |
| fix1#1 | completed / completed | completed / completed | 105.9 / 86.2 | $8.02 / $12.85 | 1,906,835 / 2,276,315 | 1.194 |
| fix2#2 | - / completed | - / completed | - / 237 | - / $0.52 | - / 634,940 | n/a |

Tokens are input + output + cache creation + cache read of the session's result record. Token breakdown (POC / Node):

| | Input | Output | Cache creation | Cache read |
|---|---|---|---|---|
| Total | 1,356 / 1,436 | 568,724 / 586,977 | 1,985,367 / 2,127,467 | 202,236,590 / 201,665,073 |

## Argument vectors

- **recorded**: the `command` field of `builder-<wp>-<attempt>.result.json` (the runner's executable and argument list joined by spaces).
- Judges: neither harness records a judge's argument list in real runs; judge argv parity is covered by the T1 stub goldens (M2).
- Compared after Tokeniser normalisation (`<run>`, `<workspace>`, `<harness>`, sessions named `<session:wp#attempt>`).

| Session | Source POC / Node | Result | Differences |
|---|---|---|---|
| 02.1#1 | recorded / recorded | identical | - |
| 02.2#1 | recorded / recorded | identical | - |
| 02.3#1 | recorded / recorded | identical | - |
| 02.4-1#1 | recorded / recorded | identical | - |
| 02.4-2#1 | recorded / recorded | identical | - |
| 02.4-3#1 | recorded / recorded | identical | - |
| 02.5#1 | recorded / recorded | identical | - |
| fix1#1 | recorded / recorded | identical | - |
| fix2#2 | - / recorded | node only | - |

## Prompts (criterion 1)

| File | Result | First differing line | Lines POC / Node | sha256/12 POC / Node |
|---|---|---|---|---|
| prompt-02.1.md | identical | - | - / - | - / - |
| prompt-02.2.md | identical | - | - / - | - / - |
| prompt-02.3.md | identical | - | - / - | - / - |
| prompt-02.4-1.md | identical | - | - / - | - / - |
| prompt-02.4-2.md | identical | - | - / - | - / - |
| prompt-02.4-3.md | identical | - | - / - | - / - |
| prompt-02.5.md | identical | - | - / - | - / - |
| requirements.md | identical | - | - / - | - / - |

## Fix briefs and judge prompts (informational, not a criterion)

| File | Result | First differing line | Lines POC / Node | sha256/12 POC / Node |
|---|---|---|---|---|
| FIX-BRIEF-1.md | differs | 4 | 19 / 19 | 3e3fd0155d48 / 399b33d43c01 |
| FIX-BRIEF-2.md | node only | - | - / - | - / 0ab27f38958d |
| judge-runtime (last attempt) | poc only | - | - / - | c1efb0c1b412 / - |
| judge-static (last attempt) | poc only | - | - / - | fd4f51bf7636 / - |

## Gates

First pass is the first journal result of each gate before any fix pass (gates that run concurrently or after a failing gate may have none); final is the evidence `gate-*.json`.

| Gate | First pass POC | First pass Node | Final POC | Final Node |
|---|---|---|---|---|
| a11y | - | - | pass (0 findings, 0 blocker) | pass (0 findings, 0 blocker) |
| boot | - | - | pass (0 findings, 0 blocker) | pass (0 findings, 0 blocker) |
| build | pass | pass | pass (0 findings, 0 blocker) | pass (0 findings, 0 blocker) |
| chrome | - | - | pass (0 findings, 0 blocker) | pass (0 findings, 0 blocker) |
| ci-store | fail (1 blocker) | - | pass (0 findings, 0 blocker) | pass (0 findings, 0 blocker) |
| ci-xml | - | - | pass (0 findings, 0 blocker) | pass (0 findings, 0 blocker) |
| codegen | pass | pass | pass (0 findings, 0 blocker) | pass (0 findings, 0 blocker) |
| design | - | - | pass (2 findings, 0 blocker) | fail (3 findings, 1 blocker) |
| e2e | - | - | pass (0 findings, 0 blocker) | pass (0 findings, 0 blocker) |
| e2e-lint | pass | fail (1 blocker) | pass (0 findings, 0 blocker) | pass (0 findings, 0 blocker) |
| mcp | pass | pass | pass (2 findings, 0 blocker) | pass (2 findings, 0 blocker) |
| smoke | - | - | pass (0 findings, 0 blocker) | pass (0 findings, 0 blocker) |
| static | pass | pass | pass (0 findings, 0 blocker) | pass (0 findings, 0 blocker) |
| unit | pass | pass | pass (0 findings, 0 blocker) | pass (0 findings, 0 blocker) |

## Judges

| Judge | POC (attempt, verdict, blockers) | Node (attempt, verdict, blockers) |
|---|---|---|
| static | 2, pass, 0 | - |
| runtime | 2, pass, 0 | - |

## Declared differences that apply to real runs

| Id | Effect on this comparison |
|---|---|
| D-07 | Applies: 8 prompt file(s) contain non-ASCII characters (prompt-02.1.md, prompt-02.2.md, prompt-02.3.md, prompt-02.4-1.md, prompt-02.4-2.md, prompt-02.4-3.md, prompt-02.5.md, requirements.md). Criterion 1 compares the files as written, but the POC hands them to Claude through the console code page, so its sessions saw a degraded prompt; Node sends UTF-8. Session behaviour, tokens and time may differ for that reason. |
| D-02 | POC 3 / Node 3 prompt(s) list hashtable properties (`IsFixedSize` ...) as pages - reproduced on purpose while parity is proven. |
| D-08 | Applies to wall times and timeout classes: the POC ends a session at stdout EOF and checks the deadline only when stdout is quiet; Node ends it when the process exits and checks every 200 ms. |
| D-11 | Gate command lines differ (`cmd.exe /d /s /c npm ...` vs `npm ...`); verdicts are unaffected. |
| D-12 | Run budget cap: POC 1200, Node 1200 USD. |
| D-13 | Concurrent gates get the same environment as sequential ones in Node; no verdict changed in the T2 replay. |

## Afterwards: resumed to green (2026-10-21)

On the owner's decision (R2 accepted, then improve), the Node workspace was resumed with one more fix pass
(`kfb resume <workspace> --max-fix-attempts 1`; the run folder was snapshotted first as `<run>-r2-snapshot`). All
completed work packages were kept; the gates re-ran, the design gate's likeness blocker was fixed in one pass
(347 s), every gate passed, both judges passed, and the stage was checkpointed as `stage-02-green`. This was also
the first real exercise of `kfb resume`.

The resume did not keep the original `--stage 02` selection and started stage 05; it was stopped before any stage-05
session ran. The POC behaves the same (POC #9, item 9); the port will record the selected stages and default a resume
to them (D-15).

## Correction: the Node builders could not run the workspace gates (found 2026-10-21)

After this report was accepted, a review found that the workspace's `scripts/verify.ps1` (carried over from the POC)
calls the harness's `scripts/Invoke-StageGate.ps1`, which does not exist in the Node repository. In this run the Node
builders invoked `verify.ps1` 84 times across their sessions and got "The build harness is not reachable" each time
it reached the gate call (seen three times in 02.5), so they never got gate feedback inside their sessions; the POC
builders did. The comparison was therefore biased against the Node harness: its extra fix pass and the first red
outcome may partly come from this rather than from builder variance alone. Fixed by `kfb gate` and a verify script
that calls it (see the commit after this note). Criteria 1, 2, 6 and 7 are unaffected; 3, 4 and 5 should be read with
this in mind.
