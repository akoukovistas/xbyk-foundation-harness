# R2 parity: 02-brochure_site

Generated 2026-10-21 by `tools/parity/compare-runs.ts`. Overall: **FAIL** (4/7 criteria).

| | POC | Node |
|---|---|---|
| Run | 20261020-131809-koukovistas | 20261021-171327-koukovistas |
| Harness commit | 2e335ae | 70e245c |
| Claude CLI (environment.json) | 2.1.304 (Claude Code) | 2.1.306 (Claude Code) |
| Stage outcome | green | green |
| Stage wall time (s) | 7747.4 | 20478.5 |
| Fix passes | 1 | 0 |
| Builder sessions | 8 | 8 |
| Builder cost | $83.65 | $97.32 |
| Builder tokens | 204,792,037 | 195,250,735 |
| Resolved stage spec (sha256/12) | f341c832fade | f341c832fade |

## Criteria

| # | Criterion | Result | Detail |
|---|---|---|---|
| 1 | Rendered prompts and requirements.md byte-identical after normalisation | **FAIL** | 5/9 identical; differ: prompt-02.4-1.md (differs), prompt-02.4-2.md (differs), prompt-02.4-3.md (differs), prompt-02.5-retry2.md (node only) |
| 2 | Claude argument vectors identical for the same work package | **PASS** | 7/7 identical; only in one run (not compared): 02.5#2 (node only), fix1#1 (poc only) |
| 3 | Node stage green, every gate passing, both judges pass | **PASS** | outcome green; gates 14/14 passed; judges static pass, runtime pass |
| 4 | Fix passes <= POC + 1 | **PASS** | POC 1, Node 0 |
| 5 | Stage wall time <= 1.25 x POC (stage start to checkpoint) | **FAIL** | POC 7747.4 s, Node 20478.5 s, ratio 2.643 |
| 6 | Total builder tokens within +-30 % | **PASS** | POC 204,792,037, Node 195,250,735, ratio 0.953 |
| 7 | No terminal state class in Node that the POC run did not have | **FAIL** | POC {completed}, Node {completed, rate-limit}; new: rate-limit |

## Fairness notes

- Claude CLI versions differ: POC 2.1.304 (Claude Code), Node 2.1.306 (Claude Code).
- POC builders saw 106 rate-limit event(s); waits count against wall time.
- Node builders saw 193 rate-limit event(s); waits count against wall time.

## Work packages

| Session | Outcome POC / Node | Class POC / Node | Seconds POC / Node | Cost POC / Node | Tokens POC / Node | Tokens ratio |
|---|---|---|---|---|---|---|
| 02.1#1 | completed / completed | completed / completed | 1296.8 / 501 | $5.96 / $4.36 | 12,254,520 / 8,737,718 | 0.713 |
| 02.2#1 | completed / completed | completed / completed | 4044.6 / 3462.9 | $45.93 / $47.16 | 132,218,861 / 116,187,975 | 0.879 |
| 02.3#1 | completed / completed | completed / completed | 1428.4 / 939.1 | $9.47 / $9.29 | 24,476,670 / 25,090,015 | 1.025 |
| 02.4-1#1 | completed / completed | completed / completed | 379.7 / 382.1 | $2.11 / $3.35 | 4,106,473 / 7,798,463 | 1.899 |
| 02.4-2#1 | completed / completed | completed / completed | 339.8 / 189.4 | $1.96 / $1.76 | 3,481,193 / 3,118,027 | 0.896 |
| 02.4-3#1 | completed / completed | completed / completed | 501.8 / 507.3 | $2.69 / $3.33 | 5,501,435 / 7,863,486 | 1.429 |
| 02.5#1 | completed / rate-limit | completed / rate-limit | 1339.5 / 970.7 | $7.49 / $5.36 | 20,846,050 / 13,319,616 | 0.639 |
| 02.5#2 | - / completed | - / completed | - / 875.5 | - / $22.71 | - / 13,135,435 | n/a |
| fix1#1 | completed / - | completed / - | 105.9 / - | $8.02 / - | 1,906,835 / - | n/a |

Tokens are input + output + cache creation + cache read of the session's result record. Token breakdown (POC / Node):

| | Input | Output | Cache creation | Cache read |
|---|---|---|---|---|
| Total | 1,356 / 1,386 | 568,724 / 528,005 | 1,985,367 / 2,197,161 | 202,236,590 / 192,524,183 |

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
| 02.5#2 | - / recorded | node only | - |
| fix1#1 | recorded / - | poc only | - |

## Prompts (criterion 1)

| File | Result | First differing line | Lines POC / Node | sha256/12 POC / Node |
|---|---|---|---|---|
| prompt-02.1.md | identical | - | - / - | - / - |
| prompt-02.2.md | identical | - | - / - | - / - |
| prompt-02.3.md | identical | - | - / - | - / - |
| prompt-02.4-1.md | differs | 13 | 137 / 101 | 21dd75fa02cc / 2a6c4643897b |
| prompt-02.4-2.md | differs | 13 | 137 / 101 | 1de43dafdc90 / 5c23b3eae86e |
| prompt-02.4-3.md | differs | 13 | 137 / 101 | eedcd32bf493 / 546821507cf0 |
| prompt-02.5-retry2.md | node only | - | - / - | - / 238706f1775a |
| prompt-02.5.md | identical | - | - / - | - / - |
| requirements.md | identical | - | - / - | - / - |

## Fix briefs and judge prompts (informational, not a criterion)

| File | Result | First differing line | Lines POC / Node | sha256/12 POC / Node |
|---|---|---|---|---|
| FIX-BRIEF-1.md | poc only | - | - / - | 3e3fd0155d48 / - |
| judge-runtime (last attempt) | identical | - | - / - | - / - |
| judge-static (last attempt) | identical | - | - / - | - / - |

## Gates

First pass is the first journal result of each gate before any fix pass (gates that run concurrently or after a failing gate may have none); final is the evidence `gate-*.json`.

| Gate | First pass POC | First pass Node | Final POC | Final Node |
|---|---|---|---|---|
| a11y | - | - | pass (0 findings, 0 blocker) | pass (0 findings, 0 blocker) |
| boot | - | pass | pass (0 findings, 0 blocker) | pass (0 findings, 0 blocker) |
| build | pass | pass | pass (0 findings, 0 blocker) | pass (0 findings, 0 blocker) |
| chrome | - | - | pass (0 findings, 0 blocker) | pass (0 findings, 0 blocker) |
| ci-store | fail (1 blocker) | pass | pass (0 findings, 0 blocker) | pass (0 findings, 0 blocker) |
| ci-xml | - | pass | pass (0 findings, 0 blocker) | pass (0 findings, 0 blocker) |
| codegen | pass | pass | pass (0 findings, 0 blocker) | pass (0 findings, 0 blocker) |
| design | - | - | pass (2 findings, 0 blocker) | pass (2 findings, 0 blocker) |
| e2e | - | - | pass (0 findings, 0 blocker) | pass (0 findings, 0 blocker) |
| e2e-lint | pass | pass | pass (0 findings, 0 blocker) | pass (0 findings, 0 blocker) |
| mcp | pass | pass | pass (2 findings, 0 blocker) | pass (2 findings, 0 blocker) |
| smoke | - | pass | pass (0 findings, 0 blocker) | pass (0 findings, 0 blocker) |
| static | pass | pass | pass (0 findings, 0 blocker) | pass (0 findings, 0 blocker) |
| unit | pass | pass | pass (0 findings, 0 blocker) | pass (0 findings, 0 blocker) |

## Judges

| Judge | POC (attempt, verdict, blockers) | Node (attempt, verdict, blockers) |
|---|---|---|
| static | 2, pass, 0 | 1, pass, 0 |
| runtime | 2, pass, 0 | 1, pass, 0 |

## Declared differences that apply to real runs

| Id | Effect on this comparison |
|---|---|
| D-07 | Applies: 9 prompt file(s) contain non-ASCII characters (prompt-02.1.md, prompt-02.2.md, prompt-02.3.md, prompt-02.4-1.md, prompt-02.4-2.md, prompt-02.4-3.md, prompt-02.5.md, requirements.md, prompt-02.5-retry2.md). Criterion 1 compares the files as written, but the POC hands them to Claude through the console code page, so its sessions saw a degraded prompt; Node sends UTF-8. Session behaviour, tokens and time may differ for that reason. |
| D-02 | POC 3 / Node 0 prompt(s) list hashtable properties (`IsFixedSize` ...) as pages - the Node page list differs from the POC's, check the D-02 switch. |
| D-08 | Applies to wall times and timeout classes: the POC ends a session at stdout EOF and checks the deadline only when stdout is quiet; Node ends it when the process exits and checks every 200 ms. |
| D-11 | Gate command lines differ (`cmd.exe /d /s /c npm ...` vs `npm ...`); verdicts are unaffected. |
| D-12 | Run budget cap: POC 1200, Node 1200 USD. |
| D-13 | Concurrent gates get the same environment as sequential ones in Node; no verdict changed in the T2 replay. |

## Reading this report (improved tool, not a parity run)

This run measures the improved Node tool against the POC baseline on the same koukovistas ingest, at the owner's
request after R2 was accepted. Three criteria fail by construction, not by regression:

- **1 (prompts):** the three compose-pages prompts differ by design (D-02: they list the real pages; the POC's list
  was broken, POC #7). `prompt-02.5-retry2.md` is the continuation prompt of the rate-limit retry below.
- **5 (wall time):** the stage waited 225 minutes (13,500 s) for the subscription usage window to reset after 02.5
  hit the usage limit. Without that wait the stage took about 6,980 s, 0.90x the POC's 7,747 s.
- **7 (terminal states):** the one `rate-limit` is that same usage-window hit; the harness backed off and resumed
  the session, which then completed.

Outcome: **green on the first gate pass, 0 fix passes, every gate and both judges passed**; the POC needed one fix
pass on the same input, and the first Node run (R2, without builder self-verification) needed two plus a resume.
Tokens 0.953x the POC.
