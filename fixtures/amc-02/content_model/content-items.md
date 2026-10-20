# Content items

13 canonical items, 97 other reusable items, 17 page items.

## Canonical items

### `AMC.Model` — 5

| Code name | `ModelTitle` | `ModelSeries` | `ModelPowertrain` | `ModelFeaturedTechnology` | `ModelKeyFacts` |
| --- | --- | --- | --- | --- | --- |
| `ModelAuroraEV` | AMC Aurora EV | `horizon` | `electric` | `TechnologyBladeCore` | 800 km WLTP range · 22 min 10–80% DC charge |
| `ModelZenithEV` | AMC Zenith EV | `horizon` | `electric` | `TechnologyEFrame3` | 720 km WLTP range · 7 seats three-row cabin |
| `ModelVegaEV` | AMC Vega EV | `horizon` | `electric` | `TechnologyBladeCore` | 480 km WLTP range · 30 min 10–80% DC charge |
| `ModelVergeHXi` | AMC Verge HX-i | `meridian` | `super-hybrid` | `TechnologySuperHX` | 120 km electric range · 1,050 km total range |
| `ModelSolsticeHXi` | AMC Solstice HX-i | `meridian` | `super-hybrid` | `TechnologySuperHX` | 95 km electric range · 980 km total range |

`ModelFeatureImage` is authored on `ModelAuroraEV` and `ModelVergeHXi` only — the two models the home page features full-bleed.

### `AMC.Technology` — 4

| Code name | `TechnologyTitle` | First `TechnologyTopics` term (hero eyebrow) | `TechnologyPowertrains` |
| --- | --- | --- | --- |
| `TechnologyBladeCore` | AMC BladeCore | `battery` | `electric`, `super-hybrid` |
| `TechnologySuperHX` | AMC SuperHX | `powertrain` | `super-hybrid` |
| `TechnologyEFrame3` | AMC e-Frame 3 | `platform` | `electric`, `super-hybrid` |
| `TechnologyCharging` | AMC charging | `charging` | `electric`, `super-hybrid` |

### `AMC.Person` — 4

| Code name | `PersonFullName` | `PersonJobTitle` | `PersonRoleGroup` | Hero facts |
| --- | --- | --- | --- | --- |
| `PersonAikoTanaka` | Aiko Tanaka | Chief Executive Officer | `leadership` | 2016 · Detroit, Michigan, United States · Strategy |
| `PersonAnnaKovac` | Anna Kovač | Chief Technology Officer | `leadership` | 2018 · Detroit, Michigan, United States · Platform |
| `PersonHarutoSato` | Haruto Sato | Head of Battery Engineering | `leadership` | 2015 · Detroit, Michigan, United States · Battery |
| `PersonMartaReyes` | Marta Reyes | Director, Europe | `regional` | 2021 · Rotterdam, Netherlands · Europe |

Role group is not a filter: the `/about` grid collects all four person pages by tree position, which is why `PersonMartaReyes` appears there with a `regional` role group.

## Reusable items

| Type | Count | Items |
| --- | --- | --- |
| `AMC.Image` | 63 | One per design image asset — 2 hero, 28 model, 17 people, 16 technology |
| `AMC.Video` | 1 | `VideoHomeArrival` — the home hero film, ambient, poster `ImageHomeAuroraDawn` |
| `AMC.MarketPrice` | 5 | `PriceAuroraEVEurope`, `PriceZenithEVEurope`, `PriceVegaEVEurope`, `PriceVergeHXiEurope`, `PriceSolsticeHXiEurope` |
| `AMC.ModelFact` | 10 | Two per model: `FactAuroraRange`/`FactAuroraCharge`, `FactZenithRange`/`FactZenithSeats`, `FactVegaRange`/`FactVegaCharge`, `FactVergeElectricRange`/`FactVergeTotalRange`, `FactSolsticeElectricRange`/`FactSolsticeTotalRange` |
| `AMC.HeroBanner` | 2 | `HeroHomeFurtherQuietly` (video, lockup), `HeroAboutMadeBatteriesFirst` |
| `AMC.CallToAction` | 2 | `CtaHomeExploreModels` (hero action; target `/` plus anchor `models`), `CtaPersonBeyondHorizon` (two actions) |
| `AMC.Card` | 2 | `CardNavZenithPromo`, `CardNavBladeCorePromo` — the two mega-panel promo tiles |
| `AMC.StorySection` | 3 | One per kind of detail page: `StoryModelJourney` *Designed around the journey*, `StoryTechnologySystem` *Engineered as one system*, `StoryPeopleHorizon` *The people behind the horizon* — all three share the eyebrow *The AMC approach* |
| `AMC.Quote` | 3 | One per kind of detail page: `QuoteVehicleDesign` (AMC vehicle design team), `QuoteEngineering` (AMC engineering), `QuoteLeadership` (AMC leadership) |
| `AMC.NavigationSection` | 6 | `NavModelsHorizon`, `NavModelsMeridian`, `NavModelsBrowse` (panel `models`, order 1–3); `NavTechnologyBattery`, `NavTechnologyPowertrain`, `NavTechnologyMore` (panel `technology`, order 1–3) |

Six items serve 13 detail pages: the five model pages read `StoryModelJourney` and `QuoteVehicleDesign`, the four technology pages read `StoryTechnologySystem` and `QuoteEngineering`, the four person pages read `StoryPeopleHorizon` and `QuoteLeadership`. No paragraph is duplicated per item.

## Assets

| Group | Files | Used as |
| --- | --- | --- |
| `hero/` | 2 images, 1 film | Home hero film and its poster, about hero |
| `models/` | 28 | Per model: 16:9 studio card image, driving hero, interior, charging, material detail; plus two full-bleed feature images and one rear studio shot for the nav promo |
| `tech/` | 16 | Per technology: a 16:9 card image, lab, installation, process detail |
| `people/` | 17 | Per person: 1:1 portrait, working, collaboration, workshop detail; one person also has a plant shot used in a gallery |
| `logo/` | 4 SVG | Chrome and the hero lockup — not content items |

Asset filenames predate the rebrand and **do not match the person**: `chen-hao*` is Haruto Sato and `lin-wei*` is Aiko Tanaka. Image item code names follow the person, never the file — `people/chen-hao.webp` is the item `ImageHarutoSatoPortrait`. The same rule applies to the design's own page filenames.

## Load-bearing literals

Vehicle base prices — `AMC.MarketPrice`, market `europe`, currency `EUR`:

| Model | `MarketPriceAmount` |
| --- | --- |
| AMC Aurora EV | 45,900 |
| AMC Zenith EV | 58,900 |
| AMC Vega EV | 29,900 |
| AMC Verge HX-i | 38,400 |
| AMC Solstice HX-i | 41,200 |

Literal widget cells — spec strips on the two composed pages, and the split-story metrics that come with each detail template's default configuration:

| Where | Cells |
| --- | --- |
| `/` spec strip | `800 km` Range, WLTP · `22 min` 10–80% charge · `3.8 s` 0–100 km/h |
| `/about` spec strip | `2009` Founded, Detroit · `5` Models in production · `42 k` People employed |
| `.Model` split story | `800 V` Electrical architecture · `6 years` Battery warranty · `5` Seats or more |
| `.Technology` split story | `800 V` System-ready voltage · `6 years` Warranty coverage · `1` Integrated engineering team |
| `.PersonDetail` split story | `2009` AMC founded · `42k` People across AMC · `5` Models in production |

Home hero: eyebrow *Horizon Series*, headline *Further, quietly*, lede *800 km on one charge. Charge to 80% in 22 minutes.*, one action *Explore the models*. About hero: eyebrow *About AMC*, headline *We made batteries first*.

## Authoring order

1. The three taxonomy groups and all 15 terms.
2. `AMC.Image` (63) and `AMC.Video` (1) — everything downstream selects them.
3. `AMC.MarketPrice` (5), `AMC.ModelFact` (10), then `AMC.StorySection` (3) and `AMC.Quote` (3) — the shared items must exist before any detail template is configured.
5. Canonical items: `AMC.Technology` (4), then `AMC.Model` (5, which reference a technology), then `AMC.Person` (4).
6. The 17 page items in tree order, each wrapping its canonical item and carrying `SEORouteKey`.
7. `AMC.HeroBanner` (2), `AMC.CallToAction` (2), `AMC.Card` (2), `AMC.NavigationSection` (6) — they hold page references, so they follow the tree.
8. Page Builder composition: the three detail template defaults, then `/` and `/about`.
