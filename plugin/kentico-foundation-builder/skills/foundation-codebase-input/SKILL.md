---
name: "foundation-codebase-input"
description: "Brings an existing website's codebase into a Kentico foundation brief, whatever it is built with (Kentico Xperience 13 or 12, WordPress, Umbraco, Jekyll, Hugo, Next.js, plain HTML): routes, design tokens, captured reference pages, verbatim copy and content-model evidence, imported with kfb ingest for Kentico sites or staged by the agent and imported with kfb prepare --source staged for everything else. Use when the source of a foundation build is a codebase."
argument-hint: "[brief-folder] [codebase-path]"
compatibility: "Requires the kfb foundation tool (KFB_HOME) and Playwright. For KX13/KX12 sources, the source database restored on a SQL Server this machine can reach."
---

# Codebase input

Read `../_shared/references/kfb.md` and `../_shared/references/agentic-inputs.md` first.

## Prerequisites

- A brief from `foundation-start`.
- The codebase path, read access, and the user's confirmation of what it is.

## Choose the route

1. **Kentico Xperience 13 or 12.** The tool reads these deterministically. Use `kfb ingest`:
   - `scan` (code and database inventory, mapping onto the foundation);
   - `run` (runs the site locally);
   - `capture` (renders the pages the build covers);
   - `records` (every live page for the migration stage).

   Then import with `kfb prepare --source ingest:<out>`. Read `kfb ingest --help` for each step. The database must be restored on a SQL Server you can reach; ask the owner for it.

2. **A design prototype** (an HTML or React build of a design, usually made from Figma): the recommended way to bring in a new design. Run it locally, then stage it as below:
   - its rendered pages are the design references (`captured-unverified`);
   - its CSS or Tailwind config gives the tokens;
   - its text is the copy. Prototypes often contain filler text (lorem ipsum, sample names); mark it as placeholder.

3. **Anything else** (WordPress, Umbraco, a static site generator, a JavaScript framework, hand-written HTML): discover it yourself and stage it, as below.

## Steps for any other codebase

Staging folder: `{brief}/../staging/codebase-{yyyymmdd}/`, starting with `STAGED.json`: `{ "schemaVersion": 1, "source": "<platform>", "ref": "{codebase-path}" }`.

1. **Source code discovery.** Read the project's own structure:
   - the router, the permalink settings, or the content folders, to list every page and its URL;
   - the templates or layouts, which become page types;
   - the navigation data;
   - the content files and their front matter;
   - forms;
   - the languages the site serves.

   Write `sitemap/routes.json` and `sitemap/navigation.json`. Import all pages in scope, not a sample. A collection the site renders no pages for (Jekyll `output: false`, a data file) is items shown inside other pages, not routes: see "Items that aren't pages" in `docs/STAGING.md`, and tell the owner when they asked for "every" one of them.

2. **Copy.** Write each page's copy, verbatim, from its source (Markdown body, CMS export, HTML) to `content/pages/{pageKey}/{culture}.md`. Never connect to a production database; ask the owner for an export. When much of a page's copy lives in templates or layouts rather than content files, take it from the built page instead: convert the rendered `<main>` to Markdown in reading order (headings, paragraphs, lists, links, `<details>` FAQs), without the header, footer and computed lists such as related posts. Front-matter fields the page never renders go in `PROVENANCE.md`, not the copy.

3. **Design discovery.** If the site can be built or served locally (the static generator's build output, `npm run dev`), use the rendered pages:
   - save one page per archetype with its CSS and images to `design/reference/`, with status `captured-unverified`, following "Capturing a built page" in `docs/STAGING.md`;
   - derive the tokens from the stylesheets (colours with how often each is used, font families and `@font-face`, the main container's `max-width`);
   - copy the images the pages use to `design/assets/`.

   If it can't run, read the stylesheets and templates for the tokens and write generated references (see `agentic-inputs.md`).

   An existing build output (`_site/`, `dist/`, `public/`) may be stale or made by a dev server: canonical URLs or links pointing at `localhost` give that away. Compare its pages with the source; if they differ, build again into a temporary folder outside the repository (for example `jekyll build --destination <temp>`, or the framework's output option), never into the source tree, and say which you used.

4. **Content-model discovery.** Record what editors manage in `PROVENANCE.md`: content types or post types and their fields, front matter keys, data files, taxonomies (categories, tags). Stage `content-model/model.json` only if the source has a model that maps cleanly; otherwise `kfb model` proposes one after the import.

5. **Import and check:**

   ```text
   kfb prepare --brief "{brief}" --source staged:"{staging}" --json
   kfb ready --brief "{brief}" --json
   ```

## Decision points for the human

- The route, and which parts of the codebase are the site in scope.
- Content types to carry over, merge or drop (reviewed again in `foundation-content-model`).
- Detected extra languages or sites are recorded, never acted on; readiness asks the owner.

## Report back

Route taken, the staging folder or ingest folder, pages and archetypes found, how the references were made, the evidence for `foundation-content-model`, and what the import reported.

## Failure handling

- Never read or copy connection strings, `appsettings*.json`, `.env`, licence files or backups into staging.
- If the codebase doesn't build or run, don't fix it beyond what its README says. Stage from the source files, with generated references, and say so.
