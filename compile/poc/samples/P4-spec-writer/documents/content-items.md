# Content items

9 canonical items, 20 other reusable items, 13 page items.

## Canonical items

### `Lumen.Service` — 3

| Code name | `ServiceTitle` | `ServiceCargoClass` | Copy source |
| --- | --- | --- | --- |
| `ServiceAlphaBargeLine` | Alpha barge line | `container` | `content_source/page-007.md` |
| `ServiceBetaBulkTransfer` | Beta bulk transfer | `bulk` | `content_source/page-008.md` |
| `ServiceGammaColdChain` | Gamma cold chain | `reefer` | `content_source/page-009.md` |

`ServiceSummary` is the `## Hero lede` section of the named file; `ServiceBody` is its `## Body`
section. Author both verbatim. Do not retype either into this document.

### `Lumen.NewsArticle` — 3

| Code name | `NewsArticlePublishedOn` | Copy source |
| --- | --- | --- |
| `NewsArticleBratislavaReeferTerminal` | 2026-05-14 | `content_source/page-010.md` |
| `NewsArticleSecondPushBoatHvo` | 2026-04-02 | `content_source/page-012.md` |
| `NewsArticleBookingDeskSingleWindow` | 2026-01-08 | `content_source/page-011.md` |

### `Lumen.Terminal` — 3

| Code name | `TerminalName` | `TerminalTelephone` | Coordinates | Source |
| --- | --- | --- | --- | --- |
| `TerminalPrague` | Prague terminal | `+420 234 567 890` | 50.0705, 14.4166 | `locations.json`, JSON-LD |
| `TerminalRotterdam` | Rotterdam terminal | `+31 10 123 4567` | 51.8955, 4.4102 | `locations.json`, JSON-LD |
| `TerminalBratislava` | Bratislava terminal | `+421 2 5555 1212` | 48.1395, 17.1352 | `locations.json`, JSON-LD |

Addresses are the `## Body` blocks of `content_source/page-003.md`, authored verbatim. Coordinates
come from `locations.json` and from nowhere else — never geocode.

## Other reusable items

| Type | Count | Notes |
| --- | --- | --- |
| `Lumen.ImageAsset` | 18 | One per image in `ASSET-MANIFEST.json`. Three carry no source alt text and need one authored |
| `Lumen.VideoAsset` | 1 | `VideoHomeRiverRun` — the home hero film, poster `ImageHomePromoPoster` |
| `Lumen.DocumentAsset` | 0 | Type registered, no item authored |

## Load-bearing literals

Reproduce each of these exactly. They are what a gate can check, and a paraphrase of one is a defect
that reads as correct.

| Literal | Kind | Appears on |
| --- | --- | --- |
| `EUR 480 per TEU` | price | home stat strip, `/services/alpha` |
| `EUR 21 per tonne` | price | `/services/beta` |
| `EUR 1 340 per reefer` | price | `/services/gamma` |
| `+420 234 567 890` | phone | footer (every page), `/contact`, `/locations`, `/about` |
| `+31 10 123 4567` | phone | `/locations` |
| `+421 2 5555 1212` | phone | `/locations` |
| `14 vessels` | count | home stat strip, `/about` |
| `1 850 km` | measure | home stat strip, `/about` |
| `48 TEU` | measure | `/services/alpha`, home card |
| `2 400 tonnes` | measure | `/services/beta` |
| `minus 18 degrees Celsius` | measure | `/services/gamma`, home card |
| `desk@lumenworks.example` | email | `/contact` |

## Assets

The asset table is reproduced verbatim from `ASSET-MANIFEST.json`. Never open an asset binary: the
table is the asset for every purpose a builder has. Upload each file through the Management API from
its server-local path under `App_Data/UploadedAssets` and bind it to the item named in *Used by*.

## Authoring order

1. Taxonomies and their terms.
2. `Lumen.ImageAsset` and `Lumen.VideoAsset` items — everything else references them.
3. `Lumen.Service`, `Lumen.NewsArticle`, `Lumen.Terminal` canonical items.
4. Page items in tree order, each referencing its canonical item and carrying its teaser fields.
5. Page Builder composition last, once every referenced item exists.
