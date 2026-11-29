---
name: "foundation-figma-input"
description: "Brings a Figma design into a Kentico foundation brief: the agent reads the Figma file through the Figma MCP (frames, variables, styles, text), stages routes, design tokens, archetypes with generated HTML reference pages, verbatim copy and model evidence in the brief layout, and imports them with kfb prepare --source staged. Use when the design for a foundation build is a Figma file."
argument-hint: "[brief-folder] [figma-file-url]"
compatibility: "Requires a Figma MCP server connected and authorised before the session starts, Playwright, and the kfb foundation tool (KFB_HOME)."
---

# Figma input

> **Untested.** This route hasn't been proven on a real build. First recommend that the owner builds the design as HTML or React (by hand, with a design-to-code tool, or with an agent) and brings it in with `foundation-codebase-input`, which captures real rendered pages. Use this skill only when the owner wants Figma directly, and tell them it is untested.

Read `../_shared/references/kfb.md`, `../_shared/references/agentic-inputs.md` and `{KFB_HOME}/docs/STAGING.md` first.

## Prerequisites

- A brief from `foundation-start`.
- A Figma MCP server connected and authorised in this session. If it is not, tell the user to add it (see the plugin's `MCP-setup.md`), restart the assistant, and stop.
- The Figma file URL, and which pages or frames are the site (not explorations, archived work or component sheets). Ask if unclear.

## Steps

Staging folder: `{brief}/../staging/figma-{yyyymmdd}/`. Start it with `STAGED.json`: `{ "schemaVersion": 1, "source": "figma", "ref": "{figma-file-url}" }`.

1. **Inventory.** List the file's pages and top-level frames. Propose which frames are page designs (desktop first; note mobile variants), which are components, and which to ignore. Wait for the user to confirm the selection.

2. **Routes.** One route per page frame: `routeKey` from the frame name or the URL the design shows, `parentRouteKey` and `navOrder` from the navigation drawn in the header. Write `sitemap/routes.json` and the menus to `sitemap/navigation.json`. A page that the navigation implies but no frame designs gets no route; list it for the owner.

3. **Tokens.** Read Figma variables and styles: colours (at least eight), font families and their weights, the type scale, spacing, and the container width (the layout grid or the content frame's width). Name each value's variable or style in `source`. Write `design/tokens.json`. Fonts: record the family and where to get it (Google Fonts, a licensed file the owner has).

4. **Archetypes.** Group the page frames into archetypes (home, landing, listing, detail, article, form, and so on), at most eight. Write `design/archetypes.json` with `status: "generated"`.

5. **Assets.** Export the images, icons and logos the selected frames use into `design/assets/`. Record rights as `unknown` unless the owner says otherwise.

6. **Copy.** For each page frame, extract the text in reading order as Markdown into `content/pages/{pageKey}/{culture}.md` with the front matter in `STAGING.md`, `ref` set to the frame's node id. Leave out or mark placeholder text.

7. **Reference pages.** For each archetype, write `design/reference/{id}.html` from its representative frame: static HTML and CSS, CSS values only from the tokens, that frame's real copy and exported images. Render it with Playwright at the frame's width, screenshot it, compare the screenshot with the frame export, and fix the obvious differences. Note the result per archetype in `PROVENANCE.md`.

8. **Model evidence.** Note repeated structures (cards, teasers, people, events, news, documents), forms and their fields in `PROVENANCE.md`. Don't stage a model; `kfb model` proposes one from the brief.

9. **Import and check:**

   ```text
   kfb prepare --brief "{brief}" --source staged:"{staging}" --json
   kfb ready --brief "{brief}" --json
   ```

   Fix the staging folder for any problem the import lists, and import again.

## Decision points for the human

- Which frames are in scope, and the archetype grouping.
- Pages implied by the navigation that no frame designs: design them, drop them, or build them on an existing archetype.
- Each placeholder or low-confidence item: real copy from the owner, removal, or (only if the owner says so) `kfb confirm --placeholders accept` later.

## Report back

The staging folder; frames selected; archetypes with their reference and how closely each matched its frame; token counts; pages and assets staged; placeholders found; what the import reported. Next: `foundation-content-model` (`kfb model`), then `foundation-brief-review`.

## Failure handling

- Figma tool calls fail or return nothing: the MCP is not authorised. Stop and ask the user to sign in and restart.
- A frame has no text layers (flattened images): record it as low confidence and ask the owner for the copy.
- Figma variables missing (styles only, or raw values): take the values from the frames, mark them `medium`, and say so.
