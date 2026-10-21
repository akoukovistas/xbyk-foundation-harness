# Content model - Northwind Bikes (stage 02)

Three routable pages, one page type, one reusable article type and two reusable field schemas.
The model is deliberately small: it exists so the harness can be exercised end to end, not to
demonstrate modelling.

## Rules that hold for every type

- **Canonical item plus thin page wrapper.** Editorial content lives in a reusable content item.
  A page item is a wrapper that references one canonical item and carries its own SEO fields.
  A later stage adds a second channel by pointing new wrappers at the same items.
- **`SEORouteKey` on every routable page.** It is the page's identity across channels and
  languages, and every cross-reference (navigation, sitemap, switcher) resolves through it.
- **Content-item-first.** No editable sentence lives in a widget property or in Razor markup.
- **No hand-typed internal URLs.** A link resolves from a route key or a web page item reference.

## Types at a glance

| Type | Kind | Purpose |
| --- | --- | --- |
| `Northwind.SEOFields` | reusable field schema | title, description, route key, no-index, canonical override, social image |
| `Northwind.TeaserFields` | reusable field schema | teaser heading, teaser summary, teaser image |
| `Northwind.Page` | page | the routable wrapper; Page Builder enabled |
| `Northwind.Article` | reusable | the canonical body content a page wrapper points at |
