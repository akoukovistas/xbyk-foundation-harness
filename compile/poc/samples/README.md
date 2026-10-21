# Checked-in sample responses

What a model would have answered, for the phases that would otherwise cost money. They exist so the
whole pipeline runs end to end offline — `Invoke-Ingest.ps1 -DryRun` renders each prompt for real,
asserts it has no unsubstituted placeholder and is inside its size budget, then reads the matching
file here instead of starting a session.

They describe **the fixture site** (`ingest/test/fixture-site/`, Lumen Works), so the e2e test
produces a `stage-spec.json` that the preflight gate can actually check rather than a stub that
passes because it asserts nothing.

| File | Phase | Consumed as |
| --- | --- | --- |
| `P2-content-model-modeler.json` | content modeler | `content-model/responses/modeler-01.json`, then `artifacts/CONTENT-MODEL.json` |
| `P2-content-model-verifier.json` | content-model verifier | `content-model/responses/verifier-01.json` |
| `P3-design-conventions.md` | design-conventions author | `out/agent-resources/design-conventions/SKILL.md` |
| `P4-spec-writer.json` | stage 02 specification | six documents + the `stageSpec` half of `stages/02-brochure_site/stage-spec.json` |
| `P5-03.json` … `P5-06.json` | stage deltas | the delta documents and `stageSpec` for stages 03-06 |

Two rules for anyone editing these:

- **They are answers, not fixtures to be bent.** If a sample stops satisfying a gate, the interesting
  question is whether a real model's answer would have satisfied it either. Loosening the gate to fit
  the sample is how a gate stops being worth running.
- **A sample must be the shape a model can actually produce.** No field the prompt does not ask for,
  no id the assembler assigns afterwards (acceptance ids in particular), and no route key the crawl
  did not hand it.
