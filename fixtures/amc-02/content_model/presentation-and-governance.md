# Presentation and governance

## Page templates

Seven templates. The three detail templates carry a **default Page Builder configuration**: the story, media band, gallery, quote and CTA placements and their literal properties are authored once on the template and inherited by every page using it — which is why no paragraph is retyped across 13 pages.

| Template | Used by | Notes |
| --- | --- | --- |
| `AMC.Templates.Home` | `/` | Full-bleed, no breadcrumb, no page body |
| `AMC.Templates.Inner` | `/about` | Renders the page `Body` between widget zones |
| `AMC.Templates.Listing` | `/models`, `/technology` | Title and route only at this phase; no listing widget placed |
| `AMC.Templates.Model` | the five model pages | 7 default placements |
| `AMC.Templates.Technology` | the four technology pages | 7 default placements |
| `AMC.Templates.PersonDetail` | the four person pages | 8 default placements |
| `AMC.Templates.Person` | — | Registered; no page item uses it at this phase |

## Sections

Three single-zone sections; the section is the only layout decision made outside a widget.

| Section | Used for |
| --- | --- |
| `AMC.Sections.Plain` | Full-bleed bands: heroes, feature blocks, the full-width media band |
| `AMC.Sections.Container` | Everything measured to the content column |
| `AMC.Sections.Wash` | The tinted bands: the leadership grid and every closing quote |

Four shared properties on every widget: `SectionEyebrow`, `SectionHeading`, `SectionText` and `SectionId`. `SectionId` produces the in-page anchor and is **not localized** — `models`, `technology` and `leadership` are the three used here.

## Widgets

| # | Widget | Reads | Key properties |
| --- | --- | --- | --- |
| 1 | Hero banner | `AMC.HeroBanner`, or the host page's canonical item | `Variant`: `campaign`·`split`·`detail`·`person`; `SelectedHeroBanner`; `ShowLockup`; `ShowBreadcrumb`; three `{value,label}` fact cells on `detail` and `person` |
| 2 | Card grid | a query over page wrappers via `AMC.TeaserFields`, or `AMC.Card` | `Variant`: `model`·`tech`·`person`·`feature`; `Columns` 3/4; `Surface` page/wash; `ShowPowertrainTabs`; `QuerySource`; `MaximumItems`; `ImageSide`; `Cards` |
| 3 | CTA | `AMC.CallToAction` | `Variant`: `copper`·`deep`·`scrim` |
| 6 | Spec strip | literal properties, falling back to `AMC.ModelFact` via `ModelKeyFacts` | `Variant`: `light`·`dark`; three or four `{value,unit,label}` cells |
| 7 | Media band | `AMC.Image` — one on `full`, two on `gallery` | `Variant`: `full`·`gallery` |
| 8 | Story section | `AMC.StorySection`, plus the canonical item's story opener where one is authored | `Variant`: `intro`·`split`; `ImageSide`; `SplitImage`; three `{value,label}` cells |
| 9 | Quote | `AMC.Quote` | `Variant`: `wash`·`plain` |

The dark band behind the split story is that variant's own styling, not a section.

## Composition per page

| Page / template | Widget sequence |
| --- | --- |
| `/` — `.Home` | 1 Hero banner `campaign`, `HeroHomeFurtherQuietly`, video, `ShowLockup`, one action · 2 Spec strip `light`, three literal cells · 3 Card grid `feature`, one hand-picked model page (Aurora EV), `ImageSide` left, descriptor and price from the canonical item, one link to the model page · 4 Card grid `feature`, one hand-picked model page (Verge HX-i), `ImageSide` right, otherwise as 3 · 5 Card grid `model`, `AMC.ModelPage` under `/models`, `Columns` 3, `ShowPowertrainTabs`, `SectionId` `models` · 6 Card grid `tech`, `AMC.TechnologyPage` under `/technology`, `MaximumItems` 3, `Columns` 3, `SectionId` `technology` |
| `/about` — `.Inner` | 1 Hero banner `split`, `HeroAboutMadeBatteriesFirst`, `ShowBreadcrumb` · 2 the page `Body`, rendered by the template, not a widget · 3 Spec strip `light`, three literal cells · 4 Card grid `person`, `AMC.PersonPage` under `/about`, `Columns` 4, `Surface` wash, `SectionId` `leadership` |
| A model page — `.Model` | 1 Hero banner `detail` over the wrapped `AMC.Model` · 2 Story section `intro`, `ModelIntroEyebrow`/`Heading`/`Body` · 3 Story section `intro`, `StoryModelJourney`, printing `StorySectionIntro` only · 4 Media band `full`, `ModelHeroImage` · 5 Story section `split`, `StoryModelJourney`, `SplitImage` the model's interior image, three literal cells · 6 Media band `gallery`, the model's charging and material-detail images · 7 Quote `wash`, `QuoteVehicleDesign` |
| A technology page — `.Technology` | As a model page, with three differences: the hero eyebrow is the first `TechnologyTopics` term, the hero has no inline link and its three fact cells are literal properties, and placement 2 prints `TechnologyIntroHeading` and `TechnologyIntroBody` with no eyebrow. Placements 3 and 5 read `StoryTechnologySystem`, placement 5's `SplitImage` is the installation image, placement 7 reads `QuoteEngineering` |
| A person page — `.PersonDetail` | 1 Hero banner `person` over the wrapped `AMC.Person` · 2 Story section `intro`, `PersonLede` as heading and `PersonBiography` as body, whose inline link is the only per-person link on the page · 3 Story section `intro`, `StoryPeopleHorizon` · 4 Media band `full`, `PersonDetailImage` · 5 Story section `split`, `StoryPeopleHorizon`, `SplitImage` the collaboration image · 6 Media band `gallery` · 7 Quote `wash`, `QuoteLeadership` · 8 CTA `deep`, `CtaPersonBeyondHorizon` |
| `/models`, `/technology` — `.Listing` | No widgets. Structural nodes |

- The model hero's three fact cells are the two `ModelKeyFacts` items plus the `europe` `ModelPriceRows` row labelled *from*; its eyebrow combines `ModelSeries` and `ModelPowertrain`; its one inline link comes from `ModelFeaturedTechnology`.
- The person hero's three fact cells are `PersonAtAMCSince`, `PersonBasedIn` and `PersonResponsibilityArea`; its eyebrow is `PersonRoleGroup`.
- Both home feature card grids link to the model page — the only action on a feature block. `ShowBreadcrumb` is `true` on all 15 designed pages except `/`.

## Editorial ownership

- One Content hub and one channel; no workspace or role separation exists at this phase, so every editor reaches every item. What follows is convention, not permission.
- Product data — `AMC.Model`, `AMC.ModelFact`, `AMC.MarketPrice` and model imagery — is owned by product marketing; prices are the only figures here that a market can invalidate.
- Editorial content — `AMC.Person`, `AMC.StorySection`, `AMC.Quote` — is owned by communications.
- The page tree, `SEORouteKey` and all Page Builder composition are owned by the web team.
- Consequence to keep in view: editing one of the six shared story and quote items changes up to five pages, and editing a detail template's default configuration changes all of its pages. That is the intent, and it makes those six items and three templates the highest-risk edits in the model.

## Acceptance checks

- 17 page items exist; 15 render a designed page and two are unlinked containers excluded from the sitemap.
- `SEORouteKey` is populated and unique on all 17.
- No reusable content type has a `slug` field, and no route is derived from a hub item.
- Exactly three `AMC.StorySection` and three `AMC.Quote` items exist, and the 13 detail pages print their story paragraphs and closing quotes from those six items only.
- The home technology grid renders three cards and `AMC charging` is not one of them, with no field anywhere marking it excluded.
- Every model page hero shows exactly one inline technology link.
- Five `AMC.MarketPrice` rows exist, all `europe`/`EUR`, one per model, and each amount appears identically on the model page hero, the home model card and — for two models — the home feature block.
- The `/about` grid renders four person cards in tree order, including the one whose role group is not `leadership`.
- The powertrain tabs on the home model grid filter to three electric and two super-hybrid models.
- The theme toggle changes no content and no route, and the cookie banner reads nothing from the Content hub.
