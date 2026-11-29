# Pitfalls, and where each one is enforced

Every entry below is a defect that actually happened, on this platform, to an agent building a real
site. Almost all of them **fail silently**: the build succeeds, the page returns 200, the log says
nothing, and the thing simply does not work. That is why this file exists and why each row ends with
the script, gate or instruction that now catches it.

Sources, cited by their own identifiers:

- **F-xx / FN-xx** — the DevEx experiment's friction log (`docs/experiment/FEEDBACK-LOG.md` in that repository)
  (F-01 to F-30, two sessions, 30 findings, 25 submitted to Kentico).
- **G-x** — the demo-build guardrails of an internal Kentico tool, carried over as `ingest/references/guardrails.md`.
- **B-x** — defects in the DevEx benchmark project itself (`feature/Manual_benchmark_run`), found while
  reading it as source material.

Enforcement columns name one of: a **gate** (`verify/gates/*.mjs` or a PowerShell gate in
`scripts/modules/gates.psm1`), a **script** (step 01, `tools/`, `scripts/`), a **prompt**
(`stages/<stage>/*.tmpl`), **CLAUDE.md** (the generated workspace's, whose pitfalls section is
`agent-resources/CLAUDE.pitfalls.md.part`), or **reference** (`stages/**/reference/*.md`, copied into
the workspace at `.harness/reference/`).

## 1. The session and its tools

| # | Pitfall | Symptom | Enforced by |
|---|---|---|---|
| F-01 | The Docs MCP is OAuth-gated and undocumented | `claude mcp list` reports **Connected** and every tool call fails. The agent then answers from memory and invents API shapes. | Step 01 prefers the claude.ai Docs connector and never passes `--strict-mcp-config` to a builder; the `mcp` gate makes a real tool call before the builder starts; CLAUDE.md: if the docs are unreachable, stop — do not answer from memory |
| F-03 | MCP servers and plugins load only at session start | The Management MCP can never exist in the session that creates the application. | Harness runs step 01 and the stage builders as separate sessions; `Register-ManagementMcp.ps1` runs between them |
| F-08 | MCP prerequisites cannot be bootstrapped by the agent | An agent that tries ends up with an empty toolset and no error | `Install-Prerequisite.ps1` + `Test-Environment.ps1` before any session; `tools/Invoke-ManagementApi.ps1` is the REST fallback that always works |
| F-09, F-16 | A subagent inherits neither dynamically loaded tools nor plugin skills | The subagent silently has no Management MCP and no skill, and improvises | Every work-package prompt says so and tells the builder to pass content, not pointers; reference material is copied into the workspace so a subagent can `Read` it by path; `tools/Invoke-ManagementApi.ps1` gives a subagent content access without the MCP |
| F-04 | The KentiCopilot plugin repository was restructured with no migration signal | A stale clone yields a confidently wrong capability assessment | `environment.json` records the plugin cache commit; the design-validation comparer is vendored and pinned under `verify/design-validation/` |
| B-1 | The benchmark booted the site only for a health probe and killed it in `finally` before launching the builder | The Management MCP builds its toolset from the OpenAPI document at start-up, so every builder session had **zero** Management tools while `CLAUDE.md` told it to prefer them. All three recorded runs ended `outcome: error` at ~$30 each, before the judge ran | The harness keeps the site running across the builder; `mcp` gate; OpenAPI + secret probe |
| B-2 | The benchmark deleted the workspace on failure, taking stderr and the transcript with it | Three failed runs, no diagnosis | All evidence copied into `runs/<runId>/` on every outcome; pre-assigned `--session-id`; terminal-state classifier; heartbeat |
| B-3 | Three opus/high sessions launched in the same second, with `MaxBudgetUsd = 0` | Rate/usage-limit signature; no budget ceiling to stop a runaway | Stages run sequentially; every session has a non-zero `--max-budget-usd` from `stages/stages.psd1`; `-MaxRunBudgetUsd` caps the run |

## 2. Starting and running the application

| # | Pitfall | Symptom | Enforced by |
|---|---|---|---|
| F-02 | Kentico parses the application's own command line | `dotnet run --urls …` exits with `Option 'urls' is unknown` | Step 01 starts the site with `ASPNETCORE_URLS` and `--no-launch-profile`; gate `static` check `dotnet-run-urls`; CLAUDE.md |
| F-21 | Page Builder's discovery service makes a real HTTPS request to the channel domain | Every Page Builder write returns `HTTP 500: Page builder discovery request failed` on an HTTP-only site | Step 01 configures `UrlResolveOptions.UseSSL = false` in Development; gate `static` check `use-ssl` |
| F-05 | The template's target framework moved ahead of the documentation | Package/TFM mismatches; `UseWebPageRouting()` is in a namespace the samples do not show | Step 01 pins the framework and the package versions; `Directory.Packages.props` from a known-good project |
| — | A running site holds `bin/**/<Prefix>.Web.dll` | `dotnet build` fails with MSB3021/MSB3027 | `tools/Restart-Site.ps1` is the only sanctioned way to build or run; the `build` gate stops the site first; every prompt repeats it |
| — | Two channels are two origins | A whole channel 404s every route when the application is not listening on its port | Step 01 reserves both ports; the `boot` gate polls every binding; gate `smoke` check `channelIsolation`; stage 04 prompt and reference |

## 3. The content model and the Management API

| # | Pitfall | Symptom | Enforced by |
|---|---|---|---|
| F-12 | A new channel's root scope allows no content type | Nothing can be created at the root, and there is no error — the create call simply has no type available | Step 01 widens the root scope after creating the channel; stage 02 and 04 prompts make it step one; stage 04 reference |
| F-11 | A page-type reference field cannot be populated through the Management API | The field exists, the call succeeds, the value is not there | The spec forbids page-type reference fields; stage 02 prompt states the rule |
| F-13 | Content-type field creation has three discoverability traps | `$type` is required on content-type fields and rejected on schema fields; reusable schemas accept only text, long text, rich text and taxonomy; icons need the `xp-` prefix | Stage 02 prompt states the schema field-type restriction; `docs/manage-cookbook.md` carries the verified recipes |
| F-15 | A page created before its template exists cannot self-heal | The page renders a 500 until the template is changed through a separate endpoint | Provisioning order in the prompts: templates → canonical items → pages → composition; gate `ci-xml` check `templates` |
| F-27 | `POST /web-pages` inserts the page **first** among its siblings, and the order is neither settable in that call nor readable back | The new page appears at the front of the menu | Prompts require a move after every create; gate `ci-xml` check `tree` asserts distinct sibling orders |
| F-20 | The Management API cannot create forms, and an empty form layout renders nothing | A form that exists and shows no fields | Out of scope for stages 02-06; recorded so a later stage does not rediscover it |
| F-24 | Reference fields read back in two different shapes; asset upload has no dry run and no delete | A round-trip that looks wrong but is not, and an upload that cannot be undone | `docs/manage-cookbook.md`: copy the upload response through verbatim as the field value |
| F-28 | `page-builder/configuration` returns `{"editableAreas": []}` for a page that has never been composed, even when the template declares an area | "Is the area there?" cannot be answered before writing to it | Prompts use the documented recipe: add the section, then read `zones[].id` from the configuration response |
| — | Continuous Integration serialization is disabled on writes | The on-disk repository silently diverges from the database, and the next stage starts from stale content | `ci-store` gate round-trip; CLAUDE.md and every prompt: after any content change, stop the site and run `--kxp-ci-store` |
| — | Codegen traps | `--type` is required or the generator prints help and exits 1; `--skip-confirmation` is required or it throws on redirected stdin; `--namespace` is required for reusable field schemas and harmful on content types; **it prints its error and still exits 0** | `scripts/regen-models.ps1`; gate `codegen`; gate `static` check `codegen-switches`; CLAUDE.md |

## 4. Search

| # | Pitfall | Symptom | Enforced by |
|---|---|---|---|
| F-18 | The Lucene package registers a module whose installer is resolved at start-up | Adding the package without `AddKenticoLucene(...)` makes the application unbootable: `No service for type ... LuceneModuleInstaller` | Gate `static` check `lucene-registration` (the biconditional); stage 05 prompt: package and call in the same change; reference |
| — | The analyzer version defaults to `LUCENE_30` | Analyzers and the index writer run with Lucene 3.0 semantics; some language analyzers do not tokenize at all | Gate `static` check `analyzer-version`; stage 05 reference quotes the benchmark's own comment |
| FN-02 | Index definitions are database rows, not code | An environment without those rows searches nothing, and nothing says so | Code-declared definition + first-run provisioner with a `definitionHash`; recreate, never edit; stage 05 prompt and reference |
| — | Strategy and analyzer names are persisted on the index rows | Renaming one side detaches the index; the library falls back to its default strategy **without a word** | `const` names referenced from both sides, asserted by a unit test; stage 05 reference |
| F-22.1 | `ILuceneIndexManager.GetIndex(name)` returns `default` *before* setting its cache dependency | "Does it exist? no → create it" poisons the cache for ten minutes; the next rebuild fails with `Attempted to log task for Lucene index 'X,' but it is not registered` — after logging that items were queued | Gate `static` check `index-getindex`; reference says to use `GetExistingIndexNames()` and `GetRequiredIndex` |
| F-22.2 | `IndexEventWebPageItemModel`'s constructor takes `(…, order, parentID)` while the docs, the sample and the package's own module pass them the other way round | Both are `int`, so it compiles and silently swaps the values | Stage 05 prompt and reference: named arguments only |
| F-22.3, F-14 | `WebPageUrl.RelativePath` returns the tilde form (`~/home`) | Anything composing it produces `https://host~/home` — a valid-looking, entirely broken URL. It reached a sitemap, canonical tags and search results | Gate `smoke` check `searchSmoke` and gate `search` check `resolvedHrefs` reject `~` in hrefs; stage 05 prompt |
| F-22.5 | `RebuildHook` is stored and nothing consumes it | A code-first index has no code-first way to refill itself | Stage 05 prompt: a Development-only rebuild endpoint, and a real query before finishing |
| F-29 | A taxonomy index out of step with the content model | **All** search returns nothing, with a bare `IndexOutOfRangeException` and HTTP 200s | `definitionHash` + recreate; gate `search` negative control (a nonsense term must return nothing, a seed term must return something) |

## 5. Rendering, and what a 200 does not prove

| # | Pitfall | Symptom | Enforced by |
|---|---|---|---|
| F-17 | Verification by HTTP status cannot see a broken page | Every route returned 200 with **invisible titles** — a `background` shorthand had reset `background-clip` | `render.page.spec.ts`'s computed-style ink check (required by `e2e-lint`); gate `design`; the runtime judge; CLAUDE.md: not done until rendered in a browser and the computed styles read |
| F-25 | `ViewData` does not survive a template result | Fallback `<title>`, all-null JSON-LD, and a test that asserted only `@type` passed anyway | Stage 02 prompt: page metadata goes through the platform's metadata service, never `ViewData`; gate `smoke` check `routes` asserts a unique, non-fallback title |
| F-26, F-30 | A new page type must be named in six independent lists — Page Builder options, navigation, sitemap, structured data, the search index definition and the indexing strategy — each failing silently | The page exists, has no Page Builder, is missing from the sitemap and the index, and emits no structured data | Generated `RegistrationCompletenessTests` (`unit` gate); CLAUDE.md; stage 02 prompt |
| F-30.1 | A sixth navigation item clipped the header on every page | A header that only fits the pages that existed when it was written | `chrome.page.spec.ts` asserts no navigation overflow at 360 px |
| F-23 | Animating a custom property on `:root` repaints the whole document; a continuously rotating full-width raster costs the same forever | 308 ms style recalculation, permanently | Recorded; the design mirror strips scripts and generates behaviour only for observed interactions |
| F-19 | A required checkbox in a Form Builder form is not enforced server-side | A consent record that does not reflect an actual agreement | Out of scope for stages 02-06; recorded for the forms stage |
| B-4 | The benchmark's stage-02 prompt told the builder to "note axe in CLAUDE.md" — and that stage's CLAUDE.md mentions neither axe nor Tailwind nor Playwright, and the project has no `package.json` | An instruction that cannot be followed | Step 01 installs the front-end toolchain and writes the CLAUDE.md that names it; `Expand-PromptTemplate` throws on an unreplaced placeholder |

## 6. Content quality — the demo-build guardrails

| # | Guardrail | Symptom of breaking it | Enforced by |
|---|---|---|---|
| G-1 | **Content-item-first.** Anything that repeats or represents a business object is a reusable content item; widget properties hold layout choices and genuinely one-off copy | Page copy lives in widget properties, so it cannot be reused, translated or found by search | Gate `ci-xml` check `contentItemFirst` (no non-layout widget property over 120 characters); every prompt |
| G-2 | **Selectors are not risky.** One endpoint's failure proves nothing about a sibling; run a real call before avoiding a component | A component family avoided on a guess, and a worse model shipped | `docs/manage-cookbook.md`; downgrades must be recorded, not assumed |
| G-3 | **Asset mandate.** Every manifest image is uploaded through the Management API and referenced from a content item | CSS gradients, inline SVG or data URIs standing in for real assets | Stage 02 content prompt; the judge looks for it |
| G-4 | **Interaction baseline.** Every behaviour the design implies actually works | A static approximation of an interactive element | The runtime judge; `chrome.page.spec.ts` |
| G-5 | **Links via selectors.** Internal links are page-selector references, never hand-typed URL strings | A slug that silently breaks when a page moves | Gate `ci-xml` check `hardCodedUrls` |
| G-R4 | **Downgrades are numbered and recorded** with their evidence | A silent downgrade — shipping the fallback and not saying so | `docs/design-deviations.md` and the stage `docs/*.md` the prompts require; the judge reads them |
| — | **Reuse faked by copying** | Two content items of the same type, nearly identical text, different code names | Gate `ci-xml` check `reuse`: shared ratio plus a trigram near-duplicate scan |

## 7. Testing and verification

| # | Pitfall | Symptom | Enforced by |
|---|---|---|---|
| B-5 | The benchmark's stage-05 prompt names only `html_design` while the judge is given all eight content-model documents | The builder is graded against a specification it was never shown. The same asymmetry exists in stage 06 | Both prompt and judge are rendered from `stage-spec.json`; the assemble lint checks the symmetry; a unit test asserts the two cover the same acceptance ids |
| — | A `test()` that navigates inside a loop | Passes on an idle machine, times out in CI, and the reporter names the test rather than the route | Gate `e2e-lint` check `no-navigation-in-loop`; `stages/reference/required-specs.md` |
| — | A suite that is green because it asserts nothing about the stage's own subject | A green localization run with no localization spec | Gate `e2e-lint` check `required-specs` |
| — | Accessibility rules that can only fail in one language | `html-has-lang`, `valid-lang` and `landmark-unique` see a different value per language, so a partial run proves nothing | `accessibility.a11y.spec.ts` iterates every language and both themes; `a11y` gate |
| — | "A 200 is not proof a page is correct" | Every gate above | The whole of section 5 |
| B-6 | The benchmark's stage-05 design mockup loads Leaflet from a CDN, and the repository carries a stray `.gitkeep copy` file | A dependency the build does not control, and editor leftovers in the deliverable | Gate `static` checks `cdn-script` and `stray-copies`; stage 05 reference vendors the library |

## 8. Secrets and repository hygiene

| # | Pitfall | Symptom | Enforced by |
|---|---|---|---|
| B-7 | The benchmark commits `CMSHashStringSalt` in `appsettings.json` and an admin password in its scripts; an internal demo tool commits a Management API secret in `appsettings.Development.json` and its `.mcp.json` | Secrets in a repository that gets handed to a partner | Step 01 keeps generated secrets in gitignored files only, sets them on the child process environment, and scans the staged diff before every commit; gate `static` check `appsettings-secrets` |
| — | The builder edits the rubric it is graded against | A stage that passes because the requirements changed | `build_resources` lives outside the workspace, is mounted read-only via `--add-dir`, is denied writes in `.claude/settings.json`, and is SHA-256 verified before judging |
| — | A half-failed stage poisons every later stage | Stage N+1 builds on content that was never correct | Commit and tag `stage-NN-green` per stage, with a database backup; stage N+1 refuses to start unless N is green |

## Reading this file as a builder

You do not have to. The ≤40-line summary that matters while you are working is the **Pitfalls** section
of the workspace's `CLAUDE.md` (`agent-resources/CLAUDE.pitfalls.md.part`), and the stage-specific
detail is in `.harness/reference/`. This file is the map from a symptom to the place that catches it —
useful when a gate fails and the message is not enough, and when someone asks why a rule exists.
