# Web page items

One channel — *AMC web*, a standard website channel on `averonmotor.com`, primary language English `en-US`, no fallback. 15 designed pages plus two structural container nodes = 17 page items.

## Channel tree

```
AMC web (en-US) — averonmotor.com
/                                 Home                StandardContentPage
├── about                         About               StandardContentPage
│   ├── aiko-tanaka               Aiko Tanaka         PersonPage
│   ├── anna-kovac                Anna Kovač          PersonPage
│   ├── haruto-sato               Haruto Sato         PersonPage
│   └── marta-reyes               Marta Reyes         PersonPage
├── models                        Models              ListingPage
│   ├── aurora-ev                 AMC Aurora EV       ModelPage
│   ├── zenith-ev                 AMC Zenith EV       ModelPage
│   ├── vega-ev                   AMC Vega EV         ModelPage
│   ├── verge-hx-i                AMC Verge HX-i      ModelPage
│   └── solstice-hx-i             AMC Solstice HX-i   ModelPage
└── technology                    Technology          ListingPage
    ├── bladecore                 AMC BladeCore       TechnologyPage
    ├── superhx                   AMC SuperHX         TechnologyPage
    ├── e-frame-3                 AMC e-Frame 3       TechnologyPage
    └── charging                  AMC charging        TechnologyPage
```

Tree order is load-bearing three times over: the person grid, the model grid and the technology grid each read their branch in order. `charging` is last under `technology` for that reason.

## Page items

| Path | Route key | Page type | Template | Name | Notes |
| --- | --- | --- | --- | --- | --- |
| `/` | `home` | `AMC.StandardContentPage` | `.Home` | Home | No breadcrumb; `Body` empty — the page is entirely widgets |
| `/about` | `about` | `AMC.StandardContentPage` | `.Inner` | About | `Body` authored: three headings, a list, an inline technology link |
| `/about/aiko-tanaka` | `about/aiko-tanaka` | `AMC.PersonPage` | `.PersonDetail` | Aiko Tanaka | → `PersonAikoTanaka` |
| `/about/anna-kovac` | `about/anna-kovac` | `AMC.PersonPage` | `.PersonDetail` | Anna Kovač | → `PersonAnnaKovac` |
| `/about/haruto-sato` | `about/haruto-sato` | `AMC.PersonPage` | `.PersonDetail` | Haruto Sato | → `PersonHarutoSato` |
| `/about/marta-reyes` | `about/marta-reyes` | `AMC.PersonPage` | `.PersonDetail` | Marta Reyes | → `PersonMartaReyes` |
| `/models` | `models` | `AMC.ListingPage` | `.Listing` | Models | Structural container: nothing links to it, `SEOExcludeFromSitemap` `true`, no widget placed |
| `/models/aurora-ev` | `models/aurora-ev` | `AMC.ModelPage` | `.Model` | AMC Aurora EV | → `ModelAuroraEV` |
| `/models/zenith-ev` | `models/zenith-ev` | `AMC.ModelPage` | `.Model` | AMC Zenith EV | → `ModelZenithEV` |
| `/models/vega-ev` | `models/vega-ev` | `AMC.ModelPage` | `.Model` | AMC Vega EV | → `ModelVegaEV` |
| `/models/verge-hx-i` | `models/verge-hx-i` | `AMC.ModelPage` | `.Model` | AMC Verge HX-i | → `ModelVergeHXi` |
| `/models/solstice-hx-i` | `models/solstice-hx-i` | `AMC.ModelPage` | `.Model` | AMC Solstice HX-i | → `ModelSolsticeHXi` |
| `/technology` | `technology` | `AMC.ListingPage` | `.Listing` | Technology | Structural container, as `/models` |
| `/technology/bladecore` | `technology/bladecore` | `AMC.TechnologyPage` | `.Technology` | AMC BladeCore | → `TechnologyBladeCore` |
| `/technology/superhx` | `technology/superhx` | `AMC.TechnologyPage` | `.Technology` | AMC SuperHX | → `TechnologySuperHX` |
| `/technology/e-frame-3` | `technology/e-frame-3` | `AMC.TechnologyPage` | `.Technology` | AMC e-Frame 3 | → `TechnologyEFrame3` |
| `/technology/charging` | `technology/charging` | `AMC.TechnologyPage` | `.Technology` | AMC charging | → `TechnologyCharging` |

Every wrapper also carries `TeaserTitle`, `TeaserSummary` and `TeaserImage`, because the grids read the wrapper and not the canonical item. `TeaserDate` is present and empty on all 17.

## URL and routing rules

- The channel's primary language carries **no URL path prefix**: English is served at `averonmotor.com/…`, and no language-prefixed path exists in the tree.
- Slugs are lower-case and hyphenated and derive from the page name — never from a design filename and never from a field on a reusable item. `AMC e-Frame 3` is `e-frame-3`; `AMC Verge HX-i` is `verge-hx-i`.
- `SEORouteKey` is required and unique per channel per language, and mirrors the English path with no leading slash. It is the route identity, independent of the slug.
- The two container nodes resolve — they are real routed pages, not folders — but nothing links to them and both are excluded from the sitemap. Their children's paths depend on them being in the tree.
- People sit directly under `/about`; there is no level between `/about` and a person.
- `#models`, `#technology` and `#leadership` are in-page anchors produced by a widget's `SectionId`, not routes. A link to one is a page target plus an anchor.
- Breadcrumbs derive from tree position and are switched on per page, never authored as content. The channel is restricted to English in routing; a request in any other language 404s.

## Pages deliberately not created

- **No people listing page** — the leadership grid is a widget on `/about`.
- **No intermediate `/about/<group>` level** — role group is a field, not a tree level.
- **No route for the mega-panel promo tiles, the footer link columns, or any story block, gallery or quote** — items, chrome, and widgets inside a detail page respectively.
