# TODO

What is left of the approved plan (`docs/ROADMAP.md`, full plan https://claude.ai/artifact/LzScK7KKHBkV55Khpq59ct),
in the order it will be done. Updated 2026-10-22.

Done so far: M0-M6 on Windows (Node harness, packs, T1/T2 parity, real parity R2, brief + adapters + compile +
readiness + `kfb model`), the agent-interface gaps (`--detach`, `status`, `resolve`, `--json`, runs root) and R3 (the
improved tool built koukovistas stage 02 green with no fix pass).

## Now: forms (`kentico.forms` pack)
Forms are released today, so they jump ahead of the deferred list. The brief and pack shapes were reserved for this
(`features[]` in `brief.json`, `features/<pack>/pack.json`, `modes`, form notification emails as an owner confirmation).

- [ ] Source what was released: the forms feature/skills/MCP tools in KentiCopilot and which XbyK version they need.
      Pin the version the build uses (the templates are pinned at 31.8.4).
- [ ] Brief: a `features/kentico.forms/` section - forms (name, fields, types, validation, required, consent,
      thank-you message or redirect, page it appears on) and notification emails, each with `_prov`.
- [ ] Inputs: detect forms in each source - POC ingest run, sales CLI crawl (`rendered.html`, `interactions.json`),
      content-model JSON, markdown - and record them in the section; never invent a field.
- [ ] Readiness: forms referenced by a page exist; every form has a notification address or an explicit "none";
      addresses are confirmed by the owner via `kfb confirm` (ask only when forms were detected; never pick one);
      placeholder addresses (example.com etc.) block.
- [ ] Pack `packs/kentico.forms/`: a stage (or work package added to stage 02) that builds the forms with the
      released tooling, places them on their pages, configures notification emails; `when` = the brief asks for forms.
- [ ] Gates: form exists in the admin with the expected fields; renders on its page; a test submission is stored and
      the notification email is queued (no real send). Acceptance rows rendered into the stage spec.
- [ ] Compile: forms section -> stage-spec fragment (stage-spec v2 already has open gate/archetype ids).
- [ ] Plugin: `foundation-brief-review` asks for form emails; doctor checks whatever the forms tooling needs.
- [ ] A real run on a site with at least one form (koukovistas has a contact form? check), compared with a run without
      the pack.

## M7: agentic inputs (split by vertical; each needs its own sample project)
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
- [ ] Publish the `kentico-foundation-builder` plugin: KentiCopilot repo branch `feature/kentico-foundation-builder`
      (local, not pushed) -> PR to the marketplace.
- [ ] npm package / `npx github:` pinned install; skills call the pinned version.
- [ ] Clean-machine walkthrough: doctor -> fix -> restart -> import -> brief review -> build -> status.

## M10: existing projects
- [ ] `kfb adopt <projectPath>` (baseline tag) so `existing-project` packs can run.
- [ ] The multi-channel pack as "add a channel" to an adopted project.
- [ ] Partner pilot: one partner, one site, green on their machine.

## Follow-ups
- [ ] `kfb compile --detach` for long decomposed compiles.
- [ ] Readiness R-10.
- [ ] `kfb package` (handover).
- [ ] Optional brief sections for literals/components.
- [ ] Static gate skips gitignored paths in general (POC #11).
- [ ] Gate reproduce commands name `kfb gate --gate <id>`.
- [ ] Confirm the CODEOWNERS slug (`@Kentico/devex`); move the repo under the Kentico org when ready.
- [ ] Still open: Kentico license as a CI secret; a Content Modeling MCP output sample; the canonical feedback MCP URL
      (one of its two URLs fails DNS).

## Deferred
Marketing automation and commerce packs, remote builds, a UI, URL crawling in this tool, real-run parity for stages
04-06.
