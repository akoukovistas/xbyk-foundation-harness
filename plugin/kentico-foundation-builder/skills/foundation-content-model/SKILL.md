---
name: "foundation-content-model"
description: "Produces and reviews the content model of a Kentico foundation brief: runs kfb model to propose one from the brief's evidence (routes, page copy, crawled or staged sources), walks the owner through it, and loops until the model passes its gate. Use when readiness reports no content model or content-model rule findings (R-01, R-04), when kfb prepare says it needs the model step, or when the owner wants to change the model before the build."
argument-hint: "[brief-folder]"
compatibility: "Requires the kfb foundation tool (KFB_HOME) and the Kentico Docs MCP."
---

# Content model

The build creates the content types, reusable field schemas and taxonomies in `content-model/model.json`, and the judges check the build against the written model in `content-model/docs/`. The owner reviews the model before compile. Changing it after the build means rebuilding stages. Read `../_shared/references/kfb.md` first.

## Prerequisites

- A brief with routes and page copy (from `foundation-import`, `foundation-figma-input`, `foundation-codebase-input` or `foundation-notes-input`).
- For Xperience modeling guidance, the `kentico-web-development` plugin's `design-to-content` skill and the Kentico Docs MCP.

## Steps

1. **Propose.** `kfb model --brief "{brief}" --json`. A modeler and a verifier (headless sessions, about 100 USD cap each) propose `content-model/model.json` from the brief's evidence and check it after every pass. Allow tens of minutes. Read `passed`, `findings`, `unmappedFamilies` and `totalCostUsd` from the JSON.

2. **Present it to the owner** by archetype:
   - content types with their fields;
   - reusable field schemas and reusable content items;
   - taxonomies;
   - which page type each route uses.

   `OVERVIEW.html` (path in `files.overview`) is the readable version; open it for them. Flag what is inferred.

3. **Changes the owner wants:** write the changed model as a staged `content-model/model.json` (with `STAGED.json` `{ "schemaVersion": 1, "source": "owner-model-review" }`) and import it with `kfb prepare --source staged:`. Then run `kfb model --brief "{brief}" --verify-only --json`, so the gate judges the owner's version. Don't hand-edit the brief's `model.json`.

4. **Repeat** until the owner accepts and the gate passes.

5. **Write the model down.** The builders and judges read `content-model/docs/*.md`; `kfb model` writes the JSON and `OVERVIEW.html`, not these documents. Write `content-model/docs/content-model.md` from the accepted model: one section per content type (purpose, fields with their types and rules, which routes use it), then reusable field schemas, taxonomies and Page Builder components. If the owner changed the model (step 3), add the document to that staging folder and import it again; a re-imported folder replaces everything it brought before, so keep the model in it too. If the owner accepted `kfb model`'s proposal as it is, stage the document on its own (a new folder holding `STAGED.json` and `content-model/docs/content-model.md`) and import that. Never add it to the codebase or design folder: that folder has no model, and re-importing it doesn't touch the one `kfb model` wrote, but keep the two apart so each import stays one thing. Keep it under about 800 lines. Then run `foundation-brief-review`.

An owner who already has a model in the tool's JSON shape (`schemas/content-model.v1.schema.json`) imports it with `kfb prepare --source content-model:"{file}"` and runs `kfb model --verify-only`.

## Decision points for the human

- Every content type, reusable item and taxonomy in the model; what is page content versus reusable content.
- Trade-offs the gate flags (for example too many content types, or selectors over their limits).

## Report back

The model in a short table (type, field count, used by which archetypes), the findings left, the owner's decisions, the cost, and whether readiness R-01 and R-04 now pass.

## Failure handling

- A model JSON of the wrong shape is kept as evidence, not imported, and readiness keeps asking for the model step. Convert it; don't force it.
- Findings the owner disagrees with: record the disagreement in the report. Don't edit rules or the validator.
- Exit 2: a session did not complete. Read `error`, then run again (answers already paid for are cached; `--fresh` ignores them).
