# Staging a source: the contract between an agent and `kfb prepare --source staged:`

Some sources can't be read by a deterministic adapter: a Figma file, a codebase in any technology, a folder of notes
or screenshots. For those, **the agent does the discovery and `kfb` checks the result**. The agent reads the
source with whatever tools fit it (the Figma MCP, the file system, a browser) and writes what it found into a
**staging folder** in the brief's own layout. `kfb prepare --source staged:<folder>` then validates every file against
the brief schemas, stamps provenance (`method: "agentic"`) and merges it into the brief like any other source.
Disagreements with earlier sources become conflicts, and readiness (`kfb ready`) runs on the result.

Discovery follows the same order whatever the technology:

1. **Source code discovery.** What the site is: pages, routes, templates, components, menus, forms, languages.
2. **Design discovery.** How it looks: tokens (colours, fonts, container width), one archetype per page type, a
   reference HTML page per archetype, assets.
3. **Content-model discovery.** What editors manage: repeated structures become content types, reusable schemas
   and taxonomies. Stage `content-model/model.json` only when the source has one that maps cleanly. Otherwise leave it
   out and run `kfb model` on the brief after the import.

The staging folder lives outside the brief, for example `C:\foundation\<slug>\staging\figma-20261130`. Never write
agent output straight into the brief: `kfb prepare` is the only writer apart from the owner's own edits.

## Layout

Every part is optional except `STAGED.json`. Paths match the brief's, so a staged file and its brief counterpart
share one schema (`schemas/brief/v1/`).

```text
staging/
  STAGED.json                         what was read (required)
  sitemap/routes.json                 routes.schema.json
  sitemap/navigation.json             navigation.schema.json
  design/tokens.json                  tokens.schema.json
  design/archetypes.json              archetypes.schema.json
  design/reference/<archetype>.html   one reference page per archetype; its stylesheets may sit beside it (css/)
  design/assets/**                    images, icons, fonts and other media, referenced from a page as ../assets/<file>
  design/ASSET-MANIFEST.json          optional: rights and source per asset (unlisted files get rights "unknown")
  content/pages/<pageKey>/<culture>.md  verbatim page copy with front matter
  content-model/model.json            content-model.v1.schema.json
  content-model/docs/*.md             the written model for the builder and the judge
  scope/instructions.md               custom instructions from the source (the owner reviews them)
  PROVENANCE.md                       the agent's notes: every item, where it came from, confidence, placeholders
```

Put media in `design/assets/` and reference it from a page as `../assets/<file>`: that is where the brief keeps
assets, lists them in the asset manifest, and copies them for the build. A file a page reaches by its own relative
path is accepted too, but it isn't in the asset manifest.

Anything else in the folder (frame exports, screenshots, notes) is kept as evidence under `sources/<id>/` in the
brief. `appsettings*.json`, `.env`, licence files, keys and database backups are never read or copied.

### `STAGED.json`

```json
{ "schemaVersion": 1, "source": "figma", "ref": "https://www.figma.com/design/<key>/<name>",
  "project": { "sourceUrl": "https://example.gov.uk", "primaryLanguage": "en-GB" } }
```

`source` is free text naming what was read (`figma`, `codebase`, `jekyll`, `notes`, `screenshots`). `project`
fills `brief.json` fields the brief doesn't have yet. It never overrides an existing brand or prefix.

### Routes

One entry per page. `pageKey` is the folder under `content/pages/` (the `routeKey` with `/` written as `--`). The
start page (`/`) has the route key `home`. Each culture the page is built in is a variant. `navOrder` is the page's
position in the main menu (1 first), or `null` when it isn't in it.

`design` names the reference page that shows this route, under `design/reference/`. Compile reads the design files,
and finds the site's forms, through these links. The design check compares every linked route with its page, so give
`design` only to the route whose copy the reference shows, never to every route of its page type: a post linked to
another post's reference fails on copy it never had.

The import keeps one link per reference and drops the rest, with a warning. When no route has the link, it finds the
one the reference shows: the archetype's only route, a route whose `pageKey` is the file name, a route named in the
archetype's `_prov.ref`, or a route whose title is the page's `<title>`.

```json
{ "schemaVersion": 1, "routes": [
  { "routeKey": "services/housing", "pageKey": "services--housing", "archetype": "detail",
    "parentRouteKey": "services", "navOrder": 2, "inSitemap": true, "container": false,
    "variants": { "en-GB": { "path": "/services/housing", "title": "Housing", "content": "services--housing/en-GB.md",
                             "design": "detail.html" } },
    "_prov": { "ref": "figma:12:345", "confidence": "high" } } ] }
```

### Tokens

At least one font family, at least eight colours and a container width. Readiness R-05 blocks without them. Name
where each value came from (a Figma variable or style, a stylesheet line).

```json
{ "kind": "design-tokens",
  "palette": [ { "hex": "#0b0c0c", "name": "text/primary", "usedAs": ["text"], "source": "figma variable text/primary" } ],
  "fontFamilies": [ { "family": "Inter", "stack": "Inter, Arial, sans-serif", "role": "body", "source": "figma text style Body/Regular" } ],
  "fontFaces": [ { "family": "Inter", "weight": "400 700", "style": "normal", "src": "assets/fonts/inter.woff2" } ],
  "typeScale": [ { "name": "h1", "px": 48, "lineHeight": 1.1, "weight": 700 } ],
  "layout": { "container": { "px": 1200 } } }
```

### Archetypes and references

At most eight archetypes, one per page type. Each one names a reference page under `design/reference/`. Use the core
ids: compile gives them meaning.

| Id | For |
|---|---|
| `home` | The home page |
| `inner` | One-off pages: about, contact, services, a 404 |
| `listing` | A page that lists others: a blog index, a news index, search results |
| `article`, `detail`, `person`, `event`, `location` | Many pages sharing one page type: posts, products, people, events, places |
| `search` | The search page |
| `container` | A folder in the tree with no page of its own |

Compile models `article`, `detail`, `person`, `event`, `listing` and `container` routes as families sharing one page
type. Another id still compiles, but its routes become one-off pages, and readiness warns when such an id covers
several routes.

| `status` | Use it for | Effect |
|---|---|---|
| `generated` | A page the agent wrote from a design (Figma frame, screenshot) | The design comparison is graded minor; the token bar stays strict |
| `captured-unverified` | A page saved from a running site (a static site's built HTML, a crawl) | Compared as the design; readiness notes it isn't verified offline |
| `missing` | A page type with no design yet | Readiness R-05 blocks until a reference arrives |

`captured` is accepted and recorded as `captured-unverified`: a staged page hasn't been verified by the tool.

```json
{ "schemaVersion": 1, "archetypes": [
  { "id": "detail", "status": "captured-unverified", "reference": "detail.html", "locale": "en-GB",
    "routeKeys": ["services/housing", "services/parking", "services/waste"],
    "_prov": { "ref": "_site/services/housing/index.html", "confidence": "high" } } ] }
```

`reference` is relative to `design/reference/`. `routeKeys` lists every route of this page type; the reference shows
one of them, and that route alone carries the `design` link.

**Capturing a built page** (a static site's output, a local dev server):
- copy its stylesheets beside it (`css/`) and its media to `design/assets/`, and rewrite absolute paths
  (`/assets/...`) to those relative ones;
- remove analytics, tag managers and other third-party scripts;
- if content only shows once a script runs (scroll-reveal, animation gates), save the DOM after it ran, or remove the
  class that hides it, and note that in `PROVENANCE.md`;
- write files as their bytes, not through `JSON.stringify` (a Node `Buffer` becomes `{"type":"Buffer",...}`); the import
  refuses a stylesheet, page or script that holds JSON;
- open the saved file with the network offline and check it still looks like the original.

A **generated reference** must be honest. Write it as static HTML and CSS, with CSS values only from `tokens.json`,
the real copy of one route of that archetype, and the source's images. Render it with Playwright at the design's
width, compare the screenshot with the frame, and record the comparison in `PROVENANCE.md`. Never invent copy to
fill a layout.

### Page copy

`content/pages/<pageKey>/<culture>.md`, the copy exactly as the source has it:

```markdown
---
pageKey: services--housing
culture: en-GB
routeKey: services/housing
title: Housing
ref: "figma:12:345"
confidence: high
---
# Housing

Apply for council housing ...
```

Front matter is flat `key: value` lines only (strings, numbers, `true`/`false`); nested YAML (lists, maps) is
refused. Structured parts of a page that the source keeps in its front matter (an FAQ, a summary, related videos) go
in the body as Markdown, in the order the page shows them, and are noted in `PROVENANCE.md` as content-model evidence.

Mark placeholder copy (lorem ipsum, design-tool default text, `[TBD]`) with `placeholder: true`, or leave it out and
list it in `PROVENANCE.md`. Readiness R-07 blocks on it until the owner supplies real copy or accepts placeholders.

### Items that aren't pages

Entries that only appear inside other pages (talks on a talks page, links to articles published elsewhere, partner
logos) are not routes. Put their text in the copy of the page that lists them, and describe them in `PROVENANCE.md`
(fields, count, where they show), so `kfb model` can make them reusable content items.

## Provenance

Every entry may carry `_prov` (`ref`, `confidence`, `placeholder`, `note`); page front matter may use the flat keys
`ref`, `confidence` and `placeholder`. The tool sets `source` to the staged source's id and `method` to `agentic`.
A claimed `human` or `deterministic` method is replaced. A generated reference is capped at `medium` confidence,
and anything with no confidence given is `medium`.

## Import, check, repeat

```text
kfb prepare --brief <brief> --source staged:<staging> --json
kfb ready --brief <brief> --json
```

If one file fails its schema, the whole folder is refused and every problem is listed. Fix the staging folder and run
prepare again. Nothing is half-imported.

Importing a folder the brief already imported replaces that earlier import: its routes, page types, tokens, pages,
model and files are taken out first, then the folder is read again under the same source id. Fix your own staging and
import it again as often as you need; it never turns into conflicts with itself. Because the folder replaces
everything it brought before, keep every file in it that should stay in the brief. A second staged folder (another design pass, the notes) gets its own source
id and merges over the first; conflicts go to `readiness/CONFLICTS.json` for the owner (`kfb resolve`).
