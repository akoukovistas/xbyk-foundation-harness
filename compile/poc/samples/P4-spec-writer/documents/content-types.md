# Content types

Two reusable field schemas, three canonical types, three asset types, five page types.

## Reusable field schemas

### `Lumen.SEOFields`

Applied to every page type. Never to a reusable type: a hub item has no route.

| Field | Type / form component | Required | Translatable | Notes |
| --- | --- | --- | --- | --- |
| `SEOFieldsMetaTitle` | Text / Text input | **Yes** | Yes | Max 60 characters |
| `SEOFieldsMetaDescription` | Long text / Text area | **Yes** | Yes | Max 160 characters |
| `SEOFieldsRouteKey` | Text / Text input | **Yes** | No | Route identity, unique per channel. Mirrors the English path with no leading slash |
| `SEOFieldsNoIndex` | Boolean / Checkbox | No | No | Excludes the page from the sitemap and sets `noindex` |
| `SEOFieldsCanonicalUrl` | Text / Text input | No | No | Empty means self-canonical |

### `Lumen.TeaserFields`

Applied to every page type. The grids read these off the wrapper, which is why a page that is never
teased still carries them.

| Field | Type / form component | Required | Translatable | Notes |
| --- | --- | --- | --- | --- |
| `TeaserFieldsTitle` | Text / Text input | **Yes** | Yes | Usually the page name; may be shorter |
| `TeaserFieldsSummary` | Long text / Text area | **Yes** | Yes | One sentence, from the page's `## Hero lede` |
| `TeaserFieldsImage` | Content item reference / Combined content selector — `Lumen.ImageAsset`, 0-1 | No | No | |
| `TeaserFieldsDate` | Date and time / Date picker | No | No | Populated on articles; present and empty elsewhere |

## Canonical types

### `Lumen.Service` — 3 items

| Field | Type / form component | Required | Translatable | Example |
| --- | --- | --- | --- | --- |
| `ServiceTitle` | Text / Text input | **Yes** | Yes | `Alpha barge line` |
| `ServiceSummary` | Long text / Text area | **Yes** | Yes | The `## Hero lede` section of the page's `content_source` file |
| `ServiceBody` | Rich text | **Yes** | Yes | The `## Body` section of the page's `content_source` file |
| `ServiceCargoClass` | Taxonomy / Tag selector — `LumenCargoClass`, 1-1 | **Yes** | No | `container` |
| `ServiceHeroImage` | Content item reference / Combined content selector — `Lumen.ImageAsset`, 1-1 | **Yes** | No | |

### `Lumen.NewsArticle` — 3 items

| Field | Type / form component | Required | Translatable | Example |
| --- | --- | --- | --- | --- |
| `NewsArticleTitle` | Text / Text input | **Yes** | Yes | |
| `NewsArticlePublishedOn` | Date and time / Date picker | **Yes** | No | `2026-05-14` |
| `NewsArticleSummary` | Long text / Text area | **Yes** | Yes | The `## Hero lede` section |
| `NewsArticleBody` | Rich text | **Yes** | Yes | The `## Body` section |
| `NewsArticleTopic` | Taxonomy / Tag selector — `LumenTopic`, 0-2 | No | No | |
| `NewsArticleImage` | Content item reference / Combined content selector — `Lumen.ImageAsset`, 1-1 | **Yes** | No | |

### `Lumen.Terminal` — 3 items

| Field | Type / form component | Required | Translatable | Example |
| --- | --- | --- | --- | --- |
| `TerminalName` | Text / Text input | **Yes** | Yes | `Prague terminal` |
| `TerminalAddress` | Long text / Text area | **Yes** | Yes | `Rasinovo nabrezi 18, 128 00 Prague 2, Czechia` |
| `TerminalTelephone` | Text / Text input | **Yes** | No | `+420 234 567 890` — an international dialling number is invariant |
| `TerminalLatitude` | Decimal number | No | No | `50.0705`, from `locations.json` only |
| `TerminalLongitude` | Decimal number | No | No | `14.4166` |

## Asset types

| Type | Fields | Notes |
| --- | --- | --- |
| `Lumen.ImageAsset` | `ImageAssetFile` (asset, required), `ImageAssetAltText` (text, required, translatable) | The only image holder. Alt text is required because three source images have none and one must be authored |
| `Lumen.VideoAsset` | `VideoAssetFile` (asset, required), `VideoAssetPoster` (reference to `Lumen.ImageAsset`, 1-1) | One item: the home hero film |
| `Lumen.DocumentAsset` | `DocumentAssetFile` (asset, required), `DocumentAssetTitle` (text, required, translatable) | Registered with **no items** at this stage. The fleet brochure PDF was recorded as excluded evidence, not captured |

## Page types

All five carry `Lumen.SEOFields` and `Lumen.TeaserFields`.

| Type | Own fields | Used by |
| --- | --- | --- |
| `Lumen.StandardContentPage` | `StandardContentPageBody` (rich text, optional) | `/`, `/about`, `/contact`, `/locations`, `/deferred` |
| `Lumen.ListingPage` | none | `/services`, `/news` |
| `Lumen.ServicePage` | `ServicePageService` (reference to `Lumen.Service`, 1-1, required) | the three service pages |
| `Lumen.NewsArticlePage` | `NewsArticlePageArticle` (reference to `Lumen.NewsArticle`, 1-1, required) | the three article pages |
| `Lumen.SearchPage` | none | **Registered, unused at this stage.** Stage 05 routes `/search` to it |

## Types deliberately not created

- **No type for the header, the footer, the language switcher or the consent banner.** Every block in
  them is classified `chrome` in the copy index: outside `main`, byte-identical on all 17 captured
  pages. Chrome is site context, not a modelling concern.
- **No `Statistic` type.** The three figures on the home page ("14 vessels", "1 850 km of navigable
  river", "EUR 480 per TEU from Rotterdam") have no independent owner, lifecycle or query need. They
  are literal properties of the stat-strip widget.
- **No `Author` or `Person` type.** No article carries a byline and no person appears anywhere on the
  site.
- **No type for the fleet tracker's vessel rows.** They arrive from a client-side feed; nothing on
  `/deferred` is authored.
- **No separate `Address` type.** An address belongs to exactly one terminal and is never queried
  apart from it.
