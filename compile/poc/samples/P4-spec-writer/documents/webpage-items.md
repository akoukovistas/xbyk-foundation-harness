# Web page items

One channel — *Lumen Works*, a standard website channel, primary language English `en-US`, no
fallback. Every designed page is a page item; there are no structural container nodes, because every
listing page (`/services`, `/news`) exists on the source site and is linked from the primary
navigation.

## Channel tree

<!-- include: webpage-items.tree.md -->

Tree order is load-bearing twice: the services grid on `/` and the article grid on `/news` each read
their branch in order.

## Page items

<!-- include: webpage-items.table.md -->

Every wrapper also carries `TeaserFieldsTitle`, `TeaserFieldsSummary` and `TeaserFieldsImage`,
because the grids read the wrapper and not the canonical item. `TeaserFieldsDate` is populated on the
three article pages and present and empty on the other ten.

## URL and routing rules

- The channel's primary language carries **no URL path prefix**: English is served at the channel
  root, and no language-prefixed path exists in the tree at this stage.
- Slugs are lower-case and hyphenated and derive from the page name — never from a design filename
  and never from a field on a reusable item.
- `SEOFieldsRouteKey` is required and unique per channel per language, and mirrors the English path
  with no leading slash. It is the route identity, independent of the slug, and stages 03, 04 and 05
  join on it.
- Breadcrumbs derive from tree position and are switched on per page, never authored as content.
  `/` has none.
- The channel is restricted to English in routing; a request in any other language 404s until stage
  03 adds a second language.

## Pages deliberately not created

- **No `/search` page.** The source site's `/search` was excluded from the crawl as a generated
  surface. `Lumen.SearchPage` is registered so stage 05 can route to it without a content-type
  change, but no page item exists at this stage.
- **No container node above `/services` or `/news`.** Both are real pages on the source site with
  their own copy, so neither needs a synthesised parent.
- **No page for the fleet brochure PDF.** It is a document, recorded as excluded evidence; a
  `Lumen.DocumentAsset` item would be the right home for it once the file is supplied.
- **No route for the cookie banner, the footer link columns or the language switcher.** Chrome.
