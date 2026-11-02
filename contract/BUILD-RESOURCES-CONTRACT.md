# Build-resources contract (frozen for phase 1)

The contract between the three workstreams. **Ingest** produces everything under `runs/<runId>/stages/<stageId>/`
except the rendered prompt and requirements. **Harness** provisions the workspace, renders prompts, runs work
packages, gates, judges and checkpoints. **Stages & gates** owns the stage manifest, prompt templates and gate
checkers. Changing anything here requires updating `stage-spec.schema.json`, both consumers, and the golden-fixture
test in `ingest/test/`.

## 1. Run layout (harness repo, gitignored)

```
runs/<runId>/                          runId = <utc yyyyMMdd-HHmmss>-<slug>
  run.json                             targetUrl, projectName, prefix, languages, adapter, createdAt, versions
  site-profile.json                    ingest summary: brand, locales detected (with evidence), families, second-channel
                                       candidates, locations, search scope, page counts, warnings
  agent-resources/
    design-conventions/SKILL.md        copied by step 01 into <workspace>/.claude/skills/design-conventions/
  stages/<stageId>/
    stage-spec.json                    THE source of truth (schema: ingest/stage-spec.schema.json)
    build_resources/
      content_model/*.md               6-8 docs, <= 1,200 lines total (judge inlines the ones the spec names)
      content_source/<pageId>.md       verbatim main-region copy per page (+ <locale>/ subfolders); never inlined
      html_design/design/*.html        static mirror; flat filenames; <locale>/ mirrors with identical filenames
      html_design/design/css/*.css     bundled site CSS (+ fonts.css when fonts are inlined)
      html_design/design/js/site.js    generated behaviour shim (observed behaviours only)
      html_design/assets/<group>/*     downscaled binaries (<= asset budget)
      html_design/ASSET-MANIFEST.json  id, file, sourceUrl, kind, role, bytes, dims, alt, usedOn[], dropped[]
      html_design/DESIGN-PAGE-MAP.json pageId <-> designFile <-> routeKey/slug candidates <-> locale files;
                                       `behaviours` (site.js), whose `theme-toggle` sets stage-spec `themeToggle`
      html_design/DESIGN-TOKENS.json   copy of the ingest token file (design gate token bar reads it here)
      html_design/CHROME-REFERENCE.json the live header at 1024/1280/1440/1920 px and every hover dropdown panel
                                       (capture-chrome.mjs); card images in html_design/assets/menu/; the chrome gate
                                       reads it (second channel: html_design/second-channel/CHROME-REFERENCE.json)
      locations.json                   same objects as stage-spec.locations (stage 05 input)
      migration/                       stage 08 only (an ingested site): MIGRATION.json (index of every live source
                                       page), records/<node>-<culture>.json (tree, URL, source type, own fields, Page
                                       Builder content, template), source-code/ (the components the pages use); written
                                       by `kfb ingest records`, read by tools/migrate in the workspace
  ingest/                              working dirs: discovery/, design/, content-model/, spec/, journal.jsonl
  evidence/<stageId>/                  harness output: rendered prompt-<wp>.md + requirements.md, stage-spec.resolved.json,
                                       criteria-hash.json, builder-<wp>-<n>.{out.jsonl,err.log,debug.log,result.json},
                                       transcript.<session>.jsonl, gates/gate-<id>.json,
                                       judge-<kind>-<n>.{prompt.md,out.jsonl,json}, judge-merged-<n>.json, FIX-BRIEF-<n>.md
  environment.json, heartbeat.jsonl, run-journal.jsonl, build-result.json, BUILD-REPORT.md
```

`stage-spec.resolved.json` = `stage-spec.json` + runtime values the harness alone knows: `channels[].origin`
(from the reserved ports), `run` block (runId, workspacePath, projectName, database). Gates and e2e tables read the
resolved file; ingest never writes origins or ports.

## 2. `stage-spec.json`

Schema: `ingest/stage-spec.schema.json` (JSON Schema 2020-12). Semantics that the schema cannot express:

- `routes[].routeKey` is unique per channel within a stage and is what the page's `SEORouteKey` field must contain.
  A page served by more than one channel appears once per channel with the same `routeKey`, the same `archetype`
  and the same `pageType`; only its variants and its composition may differ (stage 04's reuse check depends on
  this). Paths, slugs and titles are per language variant. `variants[].contentSource` is relative to
  `build_resources/content_source/` (no folder prefix); a non-primary variant carries `mode: "port"` when its copy
  came from the source site and `mode: "translate"` when it must be translated from the primary language.
- `routes[].variants` keys are cultures present in `languages[]`. Stage 02 has only the primary culture; stage 03
  adds the others; stage 04 adds routes whose `channel` is the second channel.
- `designFiles` lists at most 8 archetype representatives; the builder may open other design files through
  `DESIGN-PAGE-MAP.json` but the prompt names only these.
- `contentModelDocs` is the exact list of documents the builder is pointed at and the judge is given. No other
  document under `content_model/` is graded.
- `acceptance[].gate` decides who grades: a deterministic gate id, `judge` (static file judge) or `runtime-judge`
  (browser judge). Every id appears exactly once in the merged verdict's `checkedRequirements`.
- `expected` counts are what the `ci-xml` gate asserts; the spec writer derives them from `routes` and the content
  model and states them so a human can see what will be checked.
- Stage 03: `localization.enabled=false` makes the harness skip the stage (`disabledReason` explains). Stage 05:
  `search` is always present; `locations` may be empty (map degrades to a documented empty state = minor).
- Stage 06: `adminLocalization.tierA` is always true; `tierB.enabled` follows the languages decision.
- Stage 07: `forms.items` is what the forms detector read off the pages (`discovery/FORMS.json`: the POC's
  `detect-forms.mjs`, here `src/forms/detect.ts`); the delta is written by `write-forms-delta.mjs`, not a model. Only
  fields with a Form Builder component are in `fields`; the rest are in `unsupportedFields` and `forms.followUps`,
  which the builder writes up in `followUpDocument`. No buildable form means `enabled: false`. `forms.notifications` is
  `placeholder` unless the owner gave a forms brief (`inputs/FORMS-BRIEF.md`): the `forms` gate then requires each form
  to notify only the disabled user with `placeholderEmail` and no automation trigger. A site-wide form's `routeKeys` is
  a sample of up to five pages.

## 3. What the harness renders from the spec (never authored by ingest)

| Rendered file | Template | Notes |
|---|---|---|
| `evidence/<stageId>/prompt-<wp>.md` (also `<workspace>/.harness/prompts/<wp>.md`) | `stages/<stageId>/wp-<name>.md.tmpl` | one prompt per work package |
| `evidence/<stageId>/requirements.md` | `stages/<stageId>/requirements.md.tmpl` | one bullet per acceptance item, prefixed by its id |
| `<workspace>/tests/e2e/routes.ts`, `channels.ts`, `languages.ts` | `agent-resources/project/tests/e2e/*.ts.tmpl` | table-driven; the builder writes the specs that iterate them |
| judge prompt | `scripts/judge-prompt-template.md` | slots below |

Placeholder syntax is `{{NAME}}` only. Names: `BRAND`, `PREFIX`, `STAGE_ID`, `STAGE_NUMBER`, `SOURCE_URL`,
`PRIMARY_LANGUAGE`, `LANGUAGES` (comma list), `CHANNEL_CODE`, `CHANNEL_NAME`, `CHANNEL_ORIGIN`,
`SECOND_CHANNEL_CODE`, `SECOND_CHANNEL_NAME`, `SECOND_CHANNEL_ORIGIN`, `ROUTE_COUNT`, `ARCHETYPE_COUNT`,
`CONTENT_MODEL_DOCS` (markdown list of `build_resources/content_model/<doc>`), `DESIGN_FILES` (markdown list),
`LOCATION_COUNT`, `SEARCH_SCOPE`, `SEED_TERMS`, `REQUIREMENTS` (rendered requirement bullets),
`ACCEPTANCE_JUDGE` (judge-graded items only; this is the name — there is no `STAGE_ACCEPTANCE`),
`CONTENT_MODEL` (judge prompts only: the inlined text of the documents `contentModelDocs` names),
`CARRIED_INVARIANTS`, `GATE_RESULTS`, `CHANGED_FILES`, `SCHEMA`, `WORKSPACE_TOOLS` (the sanctioned command table),
`WP_ID`, `WP_NAME` (the work package being rendered, from `stages.psd1`), `LANGUAGE`, `LANGUAGE_DISPLAY` (set only
when the harness fans out a `PerLanguage` work package, one session per language), plus the generic accessor
`{{spec:<json.path>}}`, which renders a scalar verbatim and an array or object as 2-space-indented JSON (this is
how the e2e table templates embed `routes`, `channels` and `languages`).
`Expand-PromptTemplate` (harness, `scripts/modules/workspace.psm1`) throws on any unreplaced `{{`.
Before a stage runs, the harness copies `stages/<stageId>/reference/**` to `<workspace>/.harness/reference/<stageId>/`
and `stages/reference/**` to `<workspace>/.harness/reference/`; prompts point at those paths.

Every rendered work-package prompt MUST contain the literal strings `build_resources/content_model` when
`contentModelDocs` is non-empty, `build_resources/html_design` when `designFiles` is non-empty, and
`build_resources/content_source` when `contentSource.pageCount > 0`. The assemble lint enforces this.

Inside the workspace the builder sees the stage inputs at `build_resources/` (a read-only `--add-dir` mount of
`runs/<runId>/stages/<stageId>/build_resources`, junctioned to `<workspace>/build_resources`).

## 4. `stages/stages.psd1` (data only, `Import-PowerShellDataFile`)

```powershell
@{
  SchemaVersion = 1
  Stages = @(
    @{
      Id = '02'; Name = 'brochure_site'; RunWhen = 'Always'          # Always | Languages | Never
      MaxBudgetUsd = 50; BuilderTimeoutMinutes = 150; FixTimeoutMinutes = @(60, 45); MaxFixAttempts = 2
      Model = 'opus'; Effort = 'high'
      WorkPackages = @(
        @{ Id = '02.1'; Name = 'model';   Template = 'package-model.md.tmpl';   DependsOn = @();              Group = 'A'; Owns = 'code';    MaxBudgetUsd = 12; TimeoutMinutes = 45 }
        @{ Id = '02.2'; Name = 'code';    Template = 'package-code.md.tmpl';    DependsOn = @('02.1');        Group = 'B'; Owns = 'code';    MaxBudgetUsd = 18; TimeoutMinutes = 75 }
        @{ Id = '02.3'; Name = 'content'; Template = 'package-content.md.tmpl'; DependsOn = @('02.1');        Group = 'B'; Owns = 'content'; MaxBudgetUsd = 12; TimeoutMinutes = 60 }
        @{ Id = '02.4'; Name = 'compose'; Template = 'package-compose.md.tmpl'; DependsOn = @('02.2','02.3'); Group = 'C'; Owns = 'code';    MaxBudgetUsd = 8;  TimeoutMinutes = 45 }
      )
      Gates = @('static','build','codegen','unit','ci-store','ci-xml','boot','smoke','e2e','a11y','design')
      Judge = @{ Static = $true; Runtime = $true; Model = 'opus'; Effort = 'medium'; MaxBudgetUsd = 8; TimeoutMinutes = 25 }
    }
  )
}
```
Rules: packages in the same `Group` run concurrently; `Owns` says what kind of state a package writes (`code`,
`content`, `verify` = read-only); **at most one package per `Group` has `Builds = $true`** and only that package may
build or restart the site (`Owns='code'` packages without `Builds` write code in disjoint folders and never build);
`Owns='content'` never builds. Additive, documented keys are allowed: top-level `MaxRunBudgetUsd` and `GateCatalog`;
per stage `PerLanguageBudgetUsd`, `FixBudgetFraction`, `MinorGates`; per work package `PerLanguage`, `Builds`.
`GateCatalog` maps every gate id to its runner (`@{ Kind='node'; Script='verify/gates/ci-repo.mjs' }` or
`@{ Kind='powershell'; Function='Invoke-BuildGate' }`); the harness dispatches from it and fails fast at manifest
load if a `Gates` entry is missing from the catalog. PowerShell gate functions named by the catalog (`Invoke-McpGate`,
`Invoke-BuildGate`, `Invoke-UnitGate`, `Invoke-CiStoreGate`, `Invoke-BootGate`, `Invoke-E2eGate`, `Invoke-A11yGate`, `Invoke-FormsGate`)
live in `scripts/modules/gates.psm1`.
Canonical stage ids (folder names under `stages/`, `stageId` in specs, evidence folder names):
`02-brochure_site`, `03-localization`, `04-multi_channel`, `05-integrations`, `06-admin_localization`, `07-forms`.
A stage may declare `MinXperienceVersion` (in a pack: `minXperienceVersion`); the pipeline updates an older workspace to
it (packages, `--kxp-update`, CI re-serialization, one commit) before that stage's builders start.

## 5. Gate result JSON (`evidence/<stageId>/gates/gate-<id>.json`)

```json
{ "gate": "ci-xml", "stageId": "02-brochure_site", "startedAt": "...", "finishedAt": "...", "passed": false,
  "command": "node verify/gates/ci-repo.mjs --spec ... --repo ...", "logPath": "evidence/02-brochure_site/gates/ci-xml.log",
  "findings": [
    { "requirement": "A-02-07", "severity": "blocker",
      "evidence": "SEORouteKey empty on 3 of 23 page items: .../cms.contentitemcommondata/....xml (2 more)",
      "reproduce": "node verify/gates/ci-repo.mjs --spec ... --only routeKeys" } ] }
```
`requirement` is an acceptance id when one applies, else a short requirement sentence. `passed` is false iff any
finding has `severity: blocker`. The fix prompt is composed from these findings (requirement + evidence + reproduce),
never from suggestions.

## 6. Judge verdict JSON (benchmark-compatible, extended)

```json
{ "verdict": "pass | fail", "summary": "...",
  "findings": [ { "requirement": "A-02-12", "severity": "blocker | minor", "evidence": "..." } ],
  "checkedRequirements": [ { "id": "A-02-12", "requirement": "...", "status": "met | unmet | unverifiable" } ] }
```
The harness recomputes `verdict` (fail iff any blocker), requires every judge-graded acceptance id exactly once in
`checkedRequirements`, and merges the static and runtime verdicts into `evidence/<stageId>/judge-merged-<n>.json`.

## 7. Workspace layout produced by step 01 (`C:\xbyk-builds\<slug>-<ts>\`)

```
workspace-info.json     stage, ports {primary, secondary}, database, projectName, prefix, createdAt, bootCheck, gitTags[]
.harness/               secrets.json (gitignored), site.pid, prompts/, backups/, reference/<stageId>/ (copied from stages/)
<Prefix>.slnx  Directory.Packages.props
<Prefix>.Web/           Program.cs, appsettings.json, appsettings.Development.json (gitignored), Properties/launchSettings.json,
                        .config/dotnet-tools.json, App_Data/CIRepository, App_Data/UploadedAssets (design assets copied here)
tests/<Prefix>.Web.Tests/   tests/e2e/ (routes.ts, channels.ts, languages.ts rendered; specs by builder)   package.json  playwright.config.ts
tools/Start-Site.ps1 Stop-Site.ps1 Restart-Site.ps1 Get-SiteStatus.ps1 Invoke-ManagementApi.ps1  tools/modules/{utils,site}.psm1 (committed copies)
scripts/regen-models.ps1 verify.ps1
.mcp.json  CLAUDE.md  .claude/settings.json  .claude/skills/design-conventions/SKILL.md  build_resources -> (junction)
```

## 8. `build-result.json` v2 (summary)

Top level: `schemaVersion: 2`, `runId`, `projectName`, `targetUrl`, `workspacePath`, `harnessCommit`,
`claudeVersion`, `pluginVersions`, `budget {capUsd, spentUsd, exhausted}`, `finalOutcome`, `stages[]`. Per stage:
`id, outcome, workPackages[] {id, sessionId, outcome, terminalStateClass, seconds, costUsd, usage}, gateSeconds,
gateResults[] {gate, passed, blockerCount}, judges[] {kind, verdict, blockerCount, costUsd}, fixAttempts,
builderSeconds, costUsd, commit, tag, resultText (<= 2000 chars)`.

## 9. Ownership

| Path | Owner |
|---|---|
| `ingest/**` (except this contract and the schema) | Ingest |
| `build.ps1`, `scripts/**`, `agent-resources/**`, `timing/**`, `docs/HARNESS.md` | Harness |
| `stages/**`, `verify/gates/**`, `verify/design-validation/**` (pinned), `docs/PITFALLS.md`, `agent-resources/project/tests/e2e/*.tmpl` | Stages & gates |
| `ingest/BUILD-RESOURCES-CONTRACT.md`, `ingest/stage-spec.schema.json`, `PROVENANCE.md`, `README.md`, `CLAUDE.md` | Integration (single agent) |

## 10. Gate script command line (shared by Harness and Stages & gates)

Every Node gate under `verify/gates/<gate>.mjs` accepts the same arguments and produces the gate JSON of section 5:

```
node verify/gates/<gate>.mjs --spec <stage-spec.resolved.json> --workspace <workspacePath> --out <gate-json path> [--only <check>] [--log <path>]
```
Exit codes: `0` passed, `1` at least one blocker finding, `2` the gate itself failed to run (treated as a blocker
with `requirement: "gate <id> executable"`). The JSON is also printed to stdout. Optional flags every gate accepts:
`--minor` (downgrade this gate's blockers to `minor`; the harness passes it for gates listed in the stage's
`MinorGates`) and, for `design.mjs` only, `--reports-dir <dir>` (consume existing comparer reports instead of running
the browser). Gate ids and script names need not match (`ci-xml` runs `verify/gates/ci-repo.mjs`); the
`GateCatalog` in `stages/stages.psd1` is the authoritative mapping. Gates that wrap external tools (`build`, `unit`,
`boot`, `ci-store`, `e2e`, `a11y`, `mcp`) are PowerShell functions in `scripts/modules/gates.psm1` that emit the
same JSON; `Invoke-StageGate.ps1 -Gate <id>` dispatches from the catalog to either kind.
