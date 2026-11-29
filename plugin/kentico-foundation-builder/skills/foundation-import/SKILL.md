---
name: "foundation-import"
description: "Imports deterministic sources into a Kentico foundation brief with kfb prepare: a staging folder an agent wrote, a crawl of an existing site in the documented format, an ingested Kentico project, a run folder of the original foundation POC, a content-model JSON file, or a folder of Markdown pages with front matter. Use when the user has one of these and wants it in the brief, or when foundation-start planned an import."
argument-hint: "[brief-folder] [source-kind:source-path]"
compatibility: "Requires the kfb foundation tool (KFB_HOME) and Node.js 22.18+."
---

# Import deterministic sources

`kfb prepare` copies a source into the brief read-only and maps it into brief sections, each item with provenance. Read `../_shared/references/kfb.md` first.

## Source kinds

| Kind | Point it at | What it fills |
|---|---|---|
| `staged` | A staging folder an agent wrote in the brief layout (`foundation-figma-input`, `foundation-codebase-input`, `foundation-notes-input`, `foundation-design-reference`; contract in `{KFB_HOME}/docs/STAGING.md`) | Whatever was staged: routes, menus, tokens, archetypes and references, assets, copy, model, instructions |
| `ingest` | A folder written by `kfb ingest` (KX13/KX12: scan, run, capture, records) | Routes, captured references, tokens, copy, the source model, and the migration records |
| `crawl` | A crawl of an existing site that another tool made, in the format of `{KFB_HOME}/docs/CRAWL-FORMAT.md` (the harness doesn't crawl) | Routes, menus, verbatim copy, captured reference pages, assets, tokens, and the model when a `content-model.md` maps faithfully. Only import a site its owner asked you to rebuild |
| `poc-run` | A run folder of the original PowerShell foundation POC (`runs/<id>/`), for teams that have one | Everything. `--mode passthrough` (default) copies the run's compiled stages as they are, for a like-for-like build; `--mode decompose` takes the run apart into brief sections so other sources can be merged and the brief edited |
| `content-model` | A content-model JSON file matching the tool's `schemas/content-model.v1.schema.json` | `content-model/model.json`. Any other JSON shape is kept as evidence for `foundation-content-model` |
| `markdown` | A folder of `.md` pages whose front matter names the page (`pageKey`, `routeKey` or `path`; optional `culture`, `archetype`, `parent`, `navOrder`, `title`) | Page copy and routes; `navOrder` builds the main menu. Files without such front matter are kept for `foundation-notes-input` |

A `poc-run` source is imported first and alone. A passthrough brief takes no other sources; use `decompose` if the user wants to add any.

## Prerequisites

- A brief from `foundation-start`, except for a `poc-run`, which creates the brief when the folder does not exist (pass `--brand` and `--prefix` if the run cannot tell them).
- The source path exists and the user confirmed it is the one to use.

## Steps

1. **Confirm the plan.** Name each source, its kind, and for a POC run the mode. When several sources are given, they merge in the order given; a disagreement the tool cannot settle by its trust rule becomes a conflict.

2. **Run prepare** with all sources in one call when they are known together:

   ```text
   kfb prepare --brief "{brief}" --source {kind}:"{path}" [--source {kind}:"{path}" ...] [--mode passthrough|decompose] [--brand "{brand}" --prefix {Prefix}]
   ```

   Add `--json` and read the `kfb-prepare` object: per source its id, counts, conflicts added and unresolved, follow-up steps and warnings; `error` first.

3. **Follow up what the sources could not supply.** Each `needs the <step> step` line maps to a skill:

   | Step | Skill |
   |---|---|
   | `model` | `foundation-content-model` |
   | `notes` | `foundation-notes-input` |
   | `references` | `foundation-design-reference` |

4. **Hand over** to `foundation-brief-review`, which runs `kfb ready`.

## Decision points for the human

- Which sources to use, and passthrough versus decompose for a POC run (passthrough when they want what the POC would have built; decompose when they will add or edit inputs).
- Conflicts are not resolved here. `foundation-brief-review` presents them.
- If a source detected extra languages or another site or channel, do not act on it here. Readiness asks the owner through `foundation-brief-review`.

## Report back

For each source: id, kind, mode, counts, warnings, conflicts recorded, and follow-up steps. Then the next skill.

## Failure handling

- `unknown source kind` naming Figma, codebase, or notes: those are agentic inputs; use the matching input skill, which stages them for `staged:`.
- `the staged folder does not match the brief layout`: nothing was imported; fix every listed problem in the staging folder and run prepare again.
- `--mode applies to poc-run sources only`: drop `--mode`.
- `POC run folder not found` or a missing crawl: ask the user for the right path; never search their disk widely for it.
- Never copy secrets into the brief. The adapters skip `appsettings*.json`, `.xbyk/`, database backups, and licence files; do not add them by hand.
