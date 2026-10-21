# Provenance

Files carried over from other repositories. `provenance.json` lists every one with its source path and a hash;
`npm run check:provenance` (and CI) fails when a pinned file changes without a recorded reason. Text is hashed with
CRLF normalised to LF.

## Sources

| Source | Commit | What came over |
|---|---|---|
| `Kentico/xbyk-foundation-poc` | `2e335aefa53e7f4981413cda0c46fc12b4e4aef4` (2026-10-19) | Gates, stage prompt templates, judge templates, agent resources, stage-spec schema, build-resources contract, fixtures, docs. The Node harness in `src/` is a port of its PowerShell `build.ps1` and `scripts/`. |
| `an internal Kentico tool` (via the POC) | `9836f1f` | `vendor/design-validation/**` (the POC's pinned copy) |
| `Kentico/devex-benchmark-project`, branch `feature/Manual_benchmark_run` (via the POC) | `0dbc746` | Origin of `packs/_shared/judges/judge-prompt-template.md` and `fixtures/amc-02` |

## Where POC files landed

| Here | POC |
|---|---|
| `gates/**` | `verify/gates/**` |
| `vendor/design-validation/**` | `verify/design-validation/**` |
| `agent-resources/**` | `agent-resources/**` |
| `agent-resources/project/tools/modules/{site,utils}.psm1` | `scripts/modules/{site,utils}.psm1` (step 01 copied them into every workspace's `tools/modules`; until M8) |
| `packs/kentico.brochure-site/**` | `stages/02-brochure_site/**` |
| `packs/kentico.localization/**` | `stages/03-localization/**` |
| `packs/kentico.multi-channel/**` | `stages/04-multi_channel/**` |
| `packs/kentico.search-maps/**` | `stages/05-integrations/**` |
| `packs/kentico.admin-localization/**` | `stages/06-admin_localization/**` |
| `packs/_shared/reference/required-specs.md` | `stages/reference/required-specs.md` |
| `packs/_shared/judges/runtime-judge-prompt-template.md` | `stages/runtime-judge-prompt-template.md` |
| `packs/_shared/judges/judge-prompt-template.md` | `scripts/judge-prompt-template.md` |
| `schemas/stage-spec.v1.schema.json` | `ingest/stage-spec.schema.json` |
| `contract/BUILD-RESOURCES-CONTRACT.md` | `ingest/BUILD-RESOURCES-CONTRACT.md` (not pinned: it will describe this tool) |
| `fixtures/demo-3page/**` | `fixtures/demo-3page/**` |
| `fixtures/amc-02/**` | `ingest/test/golden/amc-02/**` |
| `docs/PITFALLS.md`, `docs/PREREQUISITES.md` | same paths (not pinned) |
| `docs/poc/HARNESS.md`, `docs/poc/stages/stages.psd1` | `docs/HARNESS.md`, `stages/stages.psd1` (reference for the port) |
| `compile/poc/scripts/**`, `compile/poc/prompts/P{3,4,5}-*.md`, `compile/poc/OWNER-DEFAULTS.md` | `ingest/scripts/**` (the nine scripts kfb compile drives and the eleven `lib/` modules they import), `ingest/prompts/**`, `ingest/OWNER-DEFAULTS.md`; verbatim, driven by `src/compile/` (M6 part 2). `compile/poc/scripts/render-webpage-items.d.mts` is not a POC file: types for the two renderers `src/compile/fragments.ts` calls |
| `compile/poc/samples/**` | `ingest/test/samples/**` (P2 modeler and verifier, P3, P4, P5-03..06 and its README; the dry-run answers) |
| `compile/poc/prompts/P2-content-model-*.md`, `compile/poc/references/**`, `compile/poc/scripts/apply-selector-limits.mjs`, `compile/poc/scripts/vendor/content-model/{validate,render}-content-model.mjs` | `ingest/prompts/P2-content-model-{modeler,verifier}.md`, `ingest/references/**` (content-model schema, guardrails, the content-model rule pack and rubric), `ingest/scripts/apply-selector-limits.mjs`, `ingest/scripts/vendor/content-model/*.mjs` (vendored by the POC from the sales CLI's design-content-model skill; its vitest tests are not carried); verbatim, driven by `src/brief/model/` (`kfb model`) |

## Edits made on arrival

Recorded per file in `provenance.json` (`edits`):

- `gates/design.mjs`: comparer path `../design-validation` to `../vendor/design-validation`.
- `gates/test/chrome.test.mjs`: borrows Playwright from `vendor/design-validation` instead of the POC's `ingest/`.
- `gates/test/required-specs.test.mjs`, `gates/test/spec-fixture.test.mjs`: reference and schema paths.

Known follow-up: gate findings still print `node verify/gates/<gate>.mjs` as their reproduce command. They change
together with the gate dispatcher port, so the T1 parity goldens recorded from the POC stay comparable until then.

Never carried over on purpose: the POC's URL crawler and ingest pipeline (it stays in the POC), the sales CLI's
`assets/foundation/` (committed secrets), and any license file or local artifact folder.
