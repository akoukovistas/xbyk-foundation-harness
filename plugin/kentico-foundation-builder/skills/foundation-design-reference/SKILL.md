---
name: "foundation-design-reference"
description: "Writes the HTML design reference for each page archetype of a Kentico foundation brief that has none (Figma-only, codebase, screenshot or notes inputs): static HTML and CSS from the brief's design tokens, the archetype's frame or screenshot and its real copy, rendered and compared with Playwright, then imported as a generated reference with kfb prepare --source staged. Use when readiness reports an archetype without a design reference (R-05)."
argument-hint: "[brief-folder] [archetype?]"
compatibility: "Requires the kfb foundation tool (KFB_HOME) and Playwright."
---

# Design reference

Read `../_shared/references/kfb.md`, `../_shared/references/agentic-inputs.md` and `{KFB_HOME}/docs/STAGING.md` first.

## Why a reference is needed

Every archetype the build uses needs an HTML reference page: the builders match it and the design gate compares against it. Captured pages (from a crawl, an ingest or a static site's output) are references already. For inputs without HTML, you write one and mark it `generated`. The build then grades the design comparison minor and keeps the token check strict.

## Steps

1. **Find the gaps.** Run `kfb ready --brief "{brief}" --json` and collect the R-05 findings saying an archetype has no design reference.

2. **Check the inputs for each gap:**
   - the archetype's frame or screenshot (from Figma staging, the owner, or a captured page);
   - the brief's `design/tokens.json` (fonts, at least eight colours, container width);
   - real copy for at least one route of that archetype in `content/pages/`.

   A missing input is a question for the owner, not a guess.

3. **Write each reference** in a staging folder (`{brief}/../staging/references-{yyyymmdd}/`, with `STAGED.json` `{ "schemaVersion": 1, "source": "references" }`):
   - `design/reference/{id}.html`: static HTML and CSS, every CSS value from the tokens, the route's real copy, and the brief's assets (relative paths into `design/assets/`).
   - `design/archetypes.json`: the archetype entries, `status: "generated"`, `reference: "{id}.html"`, and the same `routeKeys` as the brief's.

4. **Render and compare.** Render each page with Playwright at the frame's width, screenshot it, compare it with the frame, and fix what is clearly off (layout order, spacing scale, colours, type). Record the comparison per archetype in `PROVENANCE.md`.

5. **Import and check:**

   ```text
   kfb prepare --brief "{brief}" --source staged:"{staging}" --json
   kfb ready --brief "{brief}" --json
   ```

   The archetypes merge over the brief's `missing` entries. R-05 now reports them as generated.

## Decision points for the human

- Archetypes with no frame and no captured page: the owner supplies a screenshot or design, or drops the archetype.

## Report back

Per archetype: the reference written, the frame it was compared with, what still differs, and the readiness result.

## Failure handling

- Missing tokens: report them. Tokens come from the design source (`foundation-figma-input`, `foundation-codebase-input`, a crawl), never from guesses.
