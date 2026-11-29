---
name: "foundation-notes-input"
description: "Turns free-form notes, briefs, sitemaps in documents or spreadsheets, and Markdown without page front matter into routes, page copy, custom instructions and content-model evidence for a Kentico foundation brief, staged in the brief layout and imported with kfb prepare --source staged. Use when the user's inputs are notes rather than a design or a site, or when kfb prepare or readiness asks for the notes step."
argument-hint: "[brief-folder] [notes-path]"
compatibility: "Requires the kfb foundation tool (KFB_HOME)."
---

# Notes input

Read `../_shared/references/kfb.md`, `../_shared/references/agentic-inputs.md` and `{KFB_HOME}/docs/STAGING.md` first.

## Prerequisites

- A brief from `foundation-start`.
- The notes: files the user names, or the files `kfb prepare` kept from a `markdown` source because they had no page front matter (a `notes` follow-up, under `sources/<id>/unmapped/`).

## Steps

Staging folder: `{brief}/../staging/notes-{yyyymmdd}/`, starting with `STAGED.json`: `{ "schemaVersion": 1, "source": "notes", "ref": "{notes-path}" }`.

1. **Classify every file**, and confirm the classification with the user:
   - **page copy**: text that belongs on one page of the site;
   - **sitemap or structure**: lists of pages, menus, hierarchy;
   - **instruction**: requirements the build must respect (tone, integrations, page types, what not to build);
   - **model evidence**: descriptions of content types, fields, reusable items;
   - **out of scope**: everything else (say why).

2. **Structure** becomes `sitemap/routes.json` and `sitemap/navigation.json`.

3. **Page copy** becomes `content/pages/{pageKey}/{culture}.md`, verbatim, with the front matter in `STAGING.md`.

4. **Instructions** go to `scope/instructions.md`, quoted or closely paraphrased, naming the file each came from. Use a `## stage:<id>` or `## pack:<id>` heading only when a note clearly concerns one stage (`kfb packs list`). Show the user the text before importing; it becomes an owner instruction to every builder.

5. **Model evidence** goes to `PROVENANCE.md`, for `kfb model`.

6. **Import and check:**

   ```text
   kfb prepare --brief "{brief}" --source staged:"{staging}" --json
   kfb ready --brief "{brief}" --json
   ```

## Decision points for the human

- The classification, any inferred route or parent, and the wording of `scope/instructions.md`.
- Notes that mention more languages, another site or brand, or forms that send email: record them; the owner decides in `foundation-brief-review`.

## Report back

Files by class, routes and pages staged, instructions added, evidence for the content model, what was left out, and what the import reported.

## Failure handling

- Spreadsheets or documents the assistant cannot read: ask the user for a Markdown or CSV export.
- Contradictory notes: list both versions and ask the owner; don't pick one.
