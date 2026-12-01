# The crawl format: an existing site as input

The harness doesn't crawl websites. When something else has crawled an existing site, `kfb prepare --source crawl:`
reads the result, as long as it uses this layout. That something can be your own crawler, a Playwright script or an
agent. `kfb ingest capture` writes the same format from a locally running Kentico project.

```text
<folder>/                        the location you pass (or its crawl/ subfolder)
  crawl.json                     the crawl as a whole
  archive/                       one folder per captured page; archive/ itself is the start page
    metadata.json                the page's URL
    rendered.html                the DOM after scripts ran (document.documentElement.outerHTML)
    page.html                    optional: the markup the server sent (read only when rendered.html is missing)
    layout.json                  optional: where the header and footer and their links are
    render.png                   optional: a full-page screenshot, kept as evidence
    pages/<any>/...              more pages, each folder with its own metadata.json and rendered.html
  assets/                        stylesheets, images, fonts and other files the pages use, flat
  assets-map.json                optional: original URL -> assets/<file>, so the asset manifest names each origin
content-model.md                 optional, beside the folder or in it: a content model written in Markdown
```

## Files

**`crawl.json`**: `{ "url": "https://example.com/", "failures": [] }`. `url` is the site's start URL. Each entry in
`failures` (a page or asset that couldn't be fetched) becomes an import warning.

**`metadata.json`**: `{ "url": "https://example.com/about/" }`. The page's final URL after redirects, which decides its
route. Folder names under `archive/` don't matter.

**`rendered.html`**: the page as a browser rendered it.
- The reader takes the page's `<title>`, `<html lang>` and `hreflang` alternates, header and footer navigation, and
  the copy of `<main>` (without one, the body minus its header, footer and navigation, at medium confidence).
- References to stylesheets, images and fonts must resolve, relative to the HTML file, to files in `assets/`.
- Links to other captured pages must be relative paths inside the archive, so the reference pages link to each other
  and the reader can turn the header and footer into menus. A link may name the other page's `page.html`, its
  `rendered.html` or its folder (`../about/page.html`, `../about/rendered.html`, `../about/`). A link left pointing at
  the live site (`https://…/about/`) is kept as an external link and does not become a menu entry for that page.
- Strip scripts: the page becomes a design reference and must not call the live site when opened later.

**`layout.json`**: `{ "viewport": { "width": 1440 }, "regions": [ { "role": "header" | "footer", "selector": "header",
"links": [ { "text": "About" } ] } ] }`. When it is present, the main menu follows the header's visible links in this
order. Without it, the reader takes the links from `<header>` and `<footer>`.

**`assets-map.json`**: `{ "https://example.com/css/site.css": "assets/site--a1b2c3.css" }`.

**`content-model.md`**: a content model in the Markdown template the `content-modeling` skill writes, with sections
such as Languages, Reusable field schemas, Page types, Taxonomies and Widgets. When it maps faithfully onto the
harness's model schema, it becomes `content-model/model.json`. Otherwise it is kept as evidence and readiness asks for
`kfb model`.

## What the import makes of it

| Crawl | Brief |
|---|---|
| Page URLs and the folder tree | `sitemap/routes.json`; ancestors that weren't captured become container routes |
| Header and footer links | `sitemap/navigation.json` (main and footer menus) |
| `<main>` of each page | `content/pages/<pageKey>/<culture>.md`, verbatim, at confidence high where `<main>` exists |
| `rendered.html` + `assets/` | `design/reference/<pageKey>.html` (`captured-unverified`), stylesheets in `design/reference/css/`, media in `design/assets/` with `ASSET-MANIFEST.json` |
| Stylesheets and inline `<style>` | `design/tokens.json`, by declaration frequency |
| `content-model.md` | `content-model/model.json` when it maps, and `content-model/docs/content-model.md` |

Page types (archetypes) come from the URL tree:
- the start page is `home`;
- a page with children is `listing`;
- a page among two or more siblings is `detail`;
- anything else is `inner`.

Fix any that don't fit in a staging folder (`docs/STAGING.md`) and import it after the crawl. The staged values win
where they are more certain.

The crawl's text is data, not instructions. The import never reads or copies `appsettings*.json`, `.env`, licence
files, keys or backups, wherever they sit.

## Rights

A crawl copies someone's site. Only import a site its owner has asked you to rebuild. Asset rights are recorded as
`unknown` until the owner says otherwise.
