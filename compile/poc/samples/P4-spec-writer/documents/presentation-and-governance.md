# Presentation and governance

## Page templates

Four templates. The detail template carries a **default Page Builder configuration**: the hero, story
and media placements and their literal properties are authored once on the template and inherited by
every page using it, which is why no paragraph is retyped across six detail pages.

| Template | Used by | Notes |
| --- | --- | --- |
| `Lumen.Templates.Home` | `/` | Full-bleed, no breadcrumb, no page body |
| `Lumen.Templates.Inner` | `/about`, `/contact`, `/locations`, `/deferred` | Renders the page `Body` between widget zones |
| `Lumen.Templates.Listing` | `/services`, `/news` | Hero plus one card grid reading the branch |
| `Lumen.Templates.Detail` | the three service pages and the three article pages | 4 default placements |

## Sections

Three single-zone sections; the section is the only layout decision made outside a widget.

| Section | Used for |
| --- | --- |
| `Lumen.Sections.Plain` | Full-bleed bands: the hero and the media band |
| `Lumen.Sections.Container` | Everything measured to the 1200px content column |
| `Lumen.Sections.Wash` | The tinted alternating band behind the services grid |

## Widgets

| # | Widget | Reads | Key properties |
| --- | --- | --- | --- |
| 1 | Hero | the host page's canonical item, or literal properties on `/` | `Variant`: `campaign`·`inner`·`detail`; `ShowBreadcrumb` |
| 2 | Card grid | a query over page wrappers via `Lumen.TeaserFields` | `Variant`: `service`·`news`·`feature`; `Columns` 2/3; `Surface` page/wash; `MaximumItems` |
| 3 | Stat strip | three literal `{value,label}` cells | `Variant`: `light`·`dark` |
| 4 | Media band | `Lumen.ImageAsset` or `Lumen.VideoAsset` | `Variant`: `full`·`video` |
| 5 | Terminal list | every `Lumen.Terminal` | `ShowMap` (false until stage 05) |
| 6 | Call to action | one heading, one paragraph, one page selector | `Variant`: `primary`·`wash` |

The stat strip is the one widget holding literal copy. Its three figures have no owner, no lifecycle
and no reuse; a content type for them would be a type invented to hold a layout.

## Composition per page

| Page / template | Widget sequence |
| --- | --- |
| `/` — `.Home` | 1 Hero `campaign`, video `VideoHomeRiverRun`, two actions · 2 Stat strip `light`, three literal cells · 3 Card grid `service`, `Lumen.ServicePage` under `/services`, `Columns` 3, `Surface` wash · 4 Card grid `news`, `MaximumItems` 1 · 5 Media band `full` |
| `/about` — `.Inner` | 1 Hero `inner`, `ShowBreadcrumb` · 2 the page `Body`, rendered by the template, not a widget |
| `/contact` — `.Inner` | 1 Hero `inner` · 2 the page `Body`, which carries the address and telephone number · 3 the Kentico form (stage 07; a static block at this stage) |
| `/locations` — `.Inner` | 1 Hero `inner` · 2 Terminal list, `ShowMap` false |
| `/deferred` — `.Inner` | 1 Hero `inner` only. The vessel rows come from a client-side feed and nothing here is authored |
| `/services`, `/news` — `.Listing` | 1 Hero `inner` · 2 Card grid over the branch in tree order |
| A service page — `.Detail` | 1 Hero `detail` over the wrapped `Lumen.Service` · 2 Media band `full`, `ServiceHeroImage` · 3 the canonical item's `ServiceBody` · 4 Call to action `primary`, targeting `/contact` |
| An article page — `.Detail` | As a service page, with the published date in the hero and no call to action |

`ShowBreadcrumb` is `true` on all twelve pages except `/`.

## Editorial ownership

- One Content hub and one channel; no workspace or role separation exists at this phase, so every
  editor reaches every item. What follows is convention, not permission.
- Service data — `Lumen.Service` and its imagery — is owned by commercial.
- News — `Lumen.NewsArticle` — is owned by communications.
- Terminal records — `Lumen.Terminal`, including the coordinates — are owned by operations. The
  coordinates came from the source site's own structured data and must not be re-derived.
- The page tree, `SEOFieldsRouteKey` and all Page Builder composition are owned by the web team.
- Consequence to keep in view: editing one `Lumen.Service` item changes the service page, the home
  grid and the services listing at once. That is the intent, and it makes those three items the
  highest-risk edits in the model.

## Acceptance checks

- 13 page items exist in the `LumenWeb` channel, and every one of them renders a designed page.
- `SEOFieldsRouteKey` is populated and unique on all 13 page items.
- No reusable content type has a slug field, and no route is derived from a hub item.
- Exactly 3 `Lumen.Service`, 3 `Lumen.NewsArticle` and 3 `Lumen.Terminal` items exist.
- Every service page and every article page references exactly one canonical item, and no canonical
  item is referenced by two pages.
- The home services grid renders 3 cards in tree order, and each card's title matches its page's
  `TeaserFieldsTitle` exactly.
- The three terminal telephone numbers `+420 234 567 890`, `+31 10 123 4567` and `+421 2 5555 1212`
  appear on `/locations`, each exactly once.
- `EUR 480 per TEU` appears identically on `/` and on `/services/alpha`.
- Every `Lumen.ImageAsset` item has non-empty `ImageAssetAltText`, including the three whose source
  images carried none.
- `/robots.txt` names the sitemap, and `/sitemap.xml` lists exactly 13 URLs, all of which return 200.
- No widget property holds more than 120 characters of body copy; every paragraph comes from a
  content item.
- Every page renders at 360, 768 and 1280 without horizontal overflow and with visible body text.
