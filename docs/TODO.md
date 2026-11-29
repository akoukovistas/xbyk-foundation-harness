# TODO

What is left of the approved plan (`docs/ROADMAP.md`), in the order it will be done. Updated 2026-11-01.

Done so far: M0-M6 on Windows (Node harness, packs, T1/T2 parity, real parity R2, brief + adapters + compile +
readiness + `kfb model`), the agent-interface gaps (`--detach`, `status`, `resolve`, `--json`, runs root) and R3 (the
improved tool built koukovistas stage 02 green with no fix pass).

## Now: forms (`kentico.forms` pack)
Ported from the POC (e30db6e, 2d09e90, f419bff) on 2026-11-01: stage 07 builds the site's data-entry forms as Form
Builder forms (Management MCP `Form` tools, 31.10.0+), shown with the Form widget. Notifications go to a disabled
placeholder user (`placeholder@example.com`) unless the owner briefed them; what the build cannot finish is an owner
checklist, `docs/FORMS-FOLLOW-UP.md`. This replaces the earlier plan of owner-confirmed addresses before the build.

- [x] Version: new workspaces build on the latest stable Xperience from NuGet (`--xperience-version` overrides); a
      stage's `minXperienceVersion` updates an older workspace in place first (`src/workspace/xperience.ts`).
- [x] Detection: `src/forms/detect.ts` (the POC detector on a dependency-free HTML tree, D-25); `kfb compile` reads
      the brief's `features/kentico.forms/pack.json` inventory, else detects on the primary channel's design pages;
      `kfb prepare --source poc-run:... --mode decompose` carries the run's `FORMS.json` and `FORMS-BRIEF.md`.
- [x] Compile: stage 07's delta from the inventory (`write-forms-delta.mjs`, no session); disabled when nothing is
      buildable.
- [x] Pack `packs/kentico.forms/` (stage 07, `inputsOptional`), builtin `forms` gate (SQL definitions, placeholder
      notifications, a real submission counted and deleted, the follow-up document).
- [ ] A real stage 07 run (koukovistas: two contact forms; Districtsite: a newsletter sign-up). Unverified in the POC
      too: the builder creating the placeholder role, user and notification, and the full forms gate passing.
- [ ] Readiness R-12: forms checks (a form's pages exist in the sitemap, the owner brief names only forms that exist).
- [ ] Plugin: `foundation-brief-review` shows the detected forms and offers `FORMS-BRIEF.md` (recipients,
      autoresponders, reCAPTCHA keys, external forms to rebuild); doctor already compares templates with the latest.

## M7: agentic inputs (split by vertical; each needs its own sample project)
Done 2026-11-29: the agent-side route for every vertical. `kfb prepare --source staged:<dir>` takes a folder an agent
wrote in the brief layout after discovering any source (source code, design, content model), validates it against the
brief schemas and records it as `agentic` (`src/brief/adapters/staged.ts`, contract `docs/STAGING.md`). The plugin's
Figma, codebase, notes and design-reference skills stage into it; generated references are `status: generated`. What
is left below is per-vertical proof on a sample project, and deterministic helpers where they pay off.
Exit for each vertical: a brief from that source alone reaches `ready` and a green stage 02.

### M7a: HTML design (no live site)
- [ ] Sample project: static HTML/CSS design files (agency comps or a template), not crawled.
- [ ] Adapter `html-design`: pages -> routes/sitemap, CSS -> tokens, copy -> content files, assets with rights.
- [ ] `kfb generate-references` for archetypes the design does not cover (reference generator, below).

### M7b: Figma
- [ ] Sample project: a Figma file with variables, page frames and real copy (and one with Figma default text).
- [ ] `foundation-figma-input` skill: in the partner session via the Figma MCP, variables -> tokens, frames ->
      archetypes + screenshots, text -> content with placeholder detection; writes to staging, then deterministic
      validation into the brief.
- [ ] Generated HTML references per archetype (design compare minor, token bar strict).

### M7c: existing files / codebase
- [ ] Sample projects: a KX13 site (via the kentico-kx13-migration auditor), a WordPress or Umbraco export, a static
      site repo, a loose folder of markdown/docs.
- [ ] `foundation-codebase-input` skill: content types -> content model, templates -> archetypes, content -> pages;
      if the site runs locally, recommend a sales CLI crawl of localhost instead.
- [ ] `foundation-notes-input`: free-form notes -> `scope/instructions.md` and model hints.

### Shared by M7a-c: reference generator (`kfb generate-references`)
- [ ] One static HTML page per archetype from tokens + frames/screenshots + real copy; CSS only from tokens.
- [ ] Checks: token lint (`check-design-conventions.mjs` logic), Playwright render, fidelity score against the frame,
      DOM text equals the content file. Marks the archetype `generated`.
- [ ] Compile injects `design/compare` minor for generated archetypes, `design/token-bar` blocker always.

## M8: macOS
- [ ] SQL Server container target (`src/platform/sql/`, stub today); generated `sa` secret in user config.
- [ ] PowerShell-free workspace tools (`node` tool profile: `node tools/site.mjs ...`), default after parity.
- [ ] macOS CI job (the GitHub remote now exists: https://github.com/akoukovistas/xbyk-foundation-harness).
- [ ] A real green stage 02 on a Mac.

## M9: distribution
- [x] Publish the `kentico-foundation-builder` plugin: in this repository (`plugin/`, marketplace `.claude-plugin/marketplace.json`),
      not the supported KentiCopilot marketplace for now.
- [ ] npm package / `npx github:` pinned install; skills call the pinned version.
- [ ] Clean-machine walkthrough: doctor -> fix -> restart -> import -> brief review -> build -> status.

## M10: existing projects
- [ ] `kfb adopt <projectPath>` (baseline tag) so `existing-project` packs can run.
- [ ] The multi-channel pack as "add a channel" to an adopted project.
- [ ] Partner pilot: one partner, one site, green on their machine.

## Follow-ups
- [ ] `kfb compile --detach` for long decomposed compiles.
- [ ] Readiness R-10.
- [ ] Optional brief sections for literals/components.
- [ ] Static gate skips gitignored paths in general (POC #11).
- [ ] Gate reproduce commands name `kfb gate --gate <id>`.
- [ ] Confirm the CODEOWNERS slug (`@Kentico/devex`); move the repo under the Kentico org when ready.
- [ ] Still open: Kentico license as a CI secret; a Content Modeling MCP output sample; the canonical feedback MCP URL
      (one of its two URLs fails DNS).

## Deferred
Marketing automation and commerce packs, remote builds, a UI, URL crawling in this tool, real-run parity for stages
04-06.

## Out of scope for now
The tool is inputs + harness = build: it ends at a green workspace. Packaging what was built (the POC's
`New-HandoverPackage.ps1` / `New-PartnerPackage.ps1`, their Azure deploy and partner rewrites, and the forms note and
`FORMS-FOLLOW-UP.md` copy from e30db6e) is parked until a build needs to leave the machine it was made on.
