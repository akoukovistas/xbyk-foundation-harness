# Content types

Two reusable field schemas, three canonical content types, ten other reusable content types, five page content types.

## Reusable field schemas

Both are applied to all five page content types.

### `AMC.SEOFields`

| Field | Data type / form component | Required | Notes |
| --- | --- | --- | --- |
| `SEOTitle` · `SEODescription` | Text input, Text area | No | Title falls back to the page name; the design supplies a description per designed page |
| `SEOImage` | Content items / Combined content selector — `AMC.Image`, max 1 | No | — |
| `SEOCanonicalUrl` | Text / URL | No | Empty on all 17 routes |
| `SEONoIndex` · `SEOExcludeFromSitemap` | Boolean / Checkbox | No | `SEONoIndex` `false` on all 17 routes; `SEOExcludeFromSitemap` `true` on the two structural container nodes |
| `SEORouteKey` | Text / Text input | **Yes** | Unique per channel per language; the route identity, mirroring the English path (`home`, `about`, `models/aurora-ev`) |

### `AMC.TeaserFields`

| Field | Data type / form component | Required | Notes |
| --- | --- | --- | --- |
| `TeaserTitle` | Text / Text input | **Yes** | Card heading |
| `TeaserSummary` | Text / Text area | No | Card text — one line in every grid |
| `TeaserImage` | Content items / Combined content selector — `AMC.Image`, max 1 | No | 16:9 for model and technology cards, 1:1 for person cards |
| `TeaserDate` | Date and time | No | Present on every wrapper, left empty — nothing in this channel is dated |

## Canonical content types

### `AMC.Model`

| Field | Data type / form component | Required | Notes |
| --- | --- | --- | --- |
| `ModelTitle` | Text / Text input | **Yes** | `AMC Aurora EV` |
| `ModelSeries` | Text / Dropdown — `horizon`, `meridian` | **Yes** | Plain field values, not a taxonomy; printed in the hero eyebrow with the powertrain |
| `ModelLede` | Text / Text area | **Yes** | Hero lede |
| `ModelDescriptor` | Text / Text area | **Yes** | The one-line descriptor on the home feature block |
| `ModelHeroImage` | Content items — `AMC.Image`, max 1 | **Yes** | Landscape driving image; also the full-width media band |
| `ModelFeatureImage` | Content items — `AMC.Image`, max 1 | No | Full-bleed image for the home feature block; authored on two of the five models |
| `ModelPriceRows` | Content items — `AMC.MarketPrice`, min 1 | **Yes** | One `{europe, EUR}` row per model |
| `ModelKeyFacts` | Content items — `AMC.ModelFact`, ordered | **Yes** | Two per model; the hero's third fact cell is the price row |
| `ModelIntroEyebrow` · `ModelIntroHeading` · `ModelIntroBody` | Text input, Text input, Rich text | **Yes** | The narrow intro block; the body may carry inline links |
| `ModelStoryEyebrow` · `ModelStoryHeading` · `ModelStoryIntro` | Text / Text input, Text area | No | Left empty. The story opener this design prints is word-for-word the same on all five model pages, so it is authored once on a shared `AMC.StorySection` item |
| `ModelFeaturedTechnology` | Content items — `AMC.Technology`, **max 1** | **Yes** | Single-valued; drives the one inline technology link in the hero |
| `ModelPowertrain` | Taxonomy — `AMCPowertrain`, exactly 1 | **Yes** | Drives the home grid's powertrain tabs |
| `ModelTopics` | Taxonomy — `AMCTopic`, min 1 | **Yes** | Authored; no template at this phase prints it |

### `AMC.Technology`

| Field | Data type / form component | Required | Notes |
| --- | --- | --- | --- |
| `TechnologyTitle` | Text / Text input | **Yes** | `AMC BladeCore` |
| `TechnologyLede` | Text / Text area | **Yes** | Hero lede |
| `TechnologyHeroImage` | Content items — `AMC.Image`, max 1 | **Yes** | — |
| `TechnologyIntroHeading` · `TechnologyIntroBody` | Text input, Rich text | **Yes** | The narrow intro block. There is no intro eyebrow field — the design prints none |
| `TechnologyStoryEyebrow` · `TechnologyStoryHeading` · `TechnologyStoryIntro` | Text / Text input, Text area | No | Left empty — identical on all four technology pages, so authored once on a shared `AMC.StorySection` item |
| `TechnologyTopics` | Taxonomy — `AMCTopic`, min 1 | **Yes** | The **first** term is the hero eyebrow |
| `TechnologyPowertrains` | Taxonomy — `AMCPowertrain`, min 1 | **Yes** | Authored; no template at this phase prints it |

### `AMC.Person`

| Field | Data type / form component | Required | Notes |
| --- | --- | --- | --- |
| `PersonFullName` | Text / Text input | **Yes** | Page heading and card title |
| `PersonJobTitle` | Text / Text input | **Yes** | Hero lede and card role line |
| `PersonRoleGroup` | Text / Dropdown — `leadership`, `engineering`, `regional` | **Yes** | Plain field values, not a taxonomy; printed as the hero eyebrow |
| `PersonPortrait` · `PersonDetailImage` | Content items — `AMC.Image`, max 1 each | **Yes** | 1:1 portrait for the card; detail image for the hero and the full-width media band |
| `PersonLede` · `PersonBiography` | Text area, Rich text | **Yes** | The intro block heading and body; the body carries the one inline link |
| `PersonResponsibilities` | Long text | No | Authored; no template at this phase prints it |
| `PersonQuote` · `PersonQuoteAttribution` | Text area, Text input | No | Left empty — the closing quote is the same on all four person pages, so it is a shared `AMC.Quote` item |
| `PersonAtAMCSince` · `PersonBasedIn` · `PersonResponsibilityArea` | Text / Text input | **Yes** | The three hero fact cells, in that order; the year is printed verbatim |
| `PersonEducation` · `PersonExpertise` | Long text | No | Authored; no template at this phase prints them |

## Other reusable content types

Ten types, in one table because every field carries its owning type's prefix: `AMC.Image`, `AMC.Video`, `AMC.MarketPrice`, `AMC.ModelFact`, `AMC.HeroBanner`, `AMC.CallToAction`, `AMC.Card`, `AMC.StorySection`, `AMC.Quote`, `AMC.NavigationSection`. The last four of them plus `AMC.Card` hold page references and are therefore authored once per channel.

| Field | Data type / form component | Required | Notes |
| --- | --- | --- | --- |
| `ImageFile` · `ImageAltText` | Media file, Text input | **Yes** | One item per design image asset; no image in this design is decorative |
| `ImageCaption` | Text / Text area | No | Unused at this phase |
| `VideoFile` · `VideoPoster` | Media file, Content items — `AMC.Image` max 1 | **Yes** | The home hero film; the poster shows before playback and where the film cannot play |
| `VideoAccessibleName` · `VideoIsAmbient` · `VideoCaptions` | Text input, Checkbox, Media file | Name only | `VideoIsAmbient` `true` — muted, looping, no controls; captions empty, the film has no speech |
| `MarketPriceMarket` | Taxonomy — `AMCMarket`, exactly 1 | **Yes** | `europe` on every row at this phase |
| `MarketPriceCurrency` · `MarketPriceAmount` | Text input, Decimal number | **Yes** | `EUR`; number formatting is presentation, not content |
| `ModelFactValue` · `ModelFactUnit` | Text / Text input | Value only | `800` `km`, `1,050` `km`, `7` `seats` — text, because a value may carry a qualifier |
| `ModelFactLabel` · `ModelFactOrder` | Text input, Whole number | **Yes** | `WLTP range`; the order fixes the position in the hero fact row |
| `HeroBannerEyebrow` · `HeroBannerHeadline` · `HeroBannerLede` | Text input, Text input, Text area | Headline only | The headline is the page `h1` |
| `HeroBannerImage` | Content items — `AMC.Image`, max 1 | **Yes** | Also the poster surface of a video hero |
| `HeroBannerVideo` | Content items — `AMC.Video`, max 1 | No | Authored on the home hero only |
| `HeroBannerCta` | Content items — `AMC.CallToAction`, max 1 | No | One action in a hero, never two |
| `CallToActionEyebrow` · `CallToActionTitle` · `CallToActionText` | Text input, Text input, Text area | Title only | — |
| `CallToActionImage` | Content items — `AMC.Image`, max 1 | No | Unused at this phase |
| `CallToActionPrimaryLabel` · `CallToActionPrimaryTarget` · `CallToActionPrimaryAnchor` | Text input, Page selector (max 1), Text input | Label and target | The anchor appends a widget `SectionId` to the target |
| `CallToActionSecondaryLabel` · `CallToActionSecondaryTarget` · `CallToActionSecondaryAnchor` | Text input, Page selector (max 1), Text input | No | Authored only where the design shows a second action |
| `CardTitle` | Text / Text input | **Yes** | — |
| `CardKicker` · `CardText` | Text input, Text area | No | Unused at this phase |
| `CardImage` · `CardLink` | Content items — `AMC.Image` max 1, Page selector max 1 | **Yes** | 16:9 tile linking to a page in this channel |
| `StorySectionEyebrow` · `StorySectionHeading` | Text / Text input | Heading only | `The AMC approach`; the heading titles the split block |
| `StorySectionIntro` · `StorySectionBody` | Text area, Rich text | **Yes** | The standalone lead paragraph above the media band, and the body of the split block |
| `QuoteText` · `QuoteAttribution` | Text area, Text input | **Yes** | Quotation marks are presentation; the attribution is a team, not a person, on all three items |
| `NavigationSectionPanel` | Text / Dropdown — `models`, `technology` | **Yes** | Which mega panel the column belongs to |
| `NavigationSectionMarkets` | Taxonomy — `AMCMarket`, min 1 | **Yes** | `global` on all six items |
| `NavigationSectionHeading` · `NavigationSectionOrder` | Text input, Whole number | **Yes** | Column heading and its order inside the panel |
| `NavigationSectionLinks` | Page selector, ordered, min 1 | **Yes** | The link label is the target page's name |

## Page content types

All five carry `AMC.SEOFields` and `AMC.TeaserFields`; every wrapper reference is required, max 1. Own fields, by type — `AMC.StandardContentPage`, `AMC.ListingPage`, `AMC.ModelPage`, `AMC.TechnologyPage`, `AMC.PersonPage`:

| Field | Data type / form component | Required | Notes |
| --- | --- | --- | --- |
| `StandardContentPageTitle` | Text / Text input | **Yes** | — |
| `Eyebrow` · `Lede` | Text input, Text area | No | On `AMC.StandardContentPage` and `AMC.ListingPage`; empty on both container nodes |
| `Body` | Rich text | No | Template-rendered prose; authored on `/about`, empty on `/` |
| `ShowBreadcrumb` | Boolean / Checkbox | No | `true` on `/about`, `false` on `/` |
| `Topics` | Taxonomy — `AMCTopic` | No | — |
| `ListingPageTitle` | Text / Text input | **Yes** | — |
| `ContentTypes` · `Source` · `FilterTags` · `TypeTabs` · `PageSize` · `OrderBy` | Content type selector, Page selector, Taxonomy, Checkbox, Whole number, Dropdown | No | All empty: at this phase both listing pages are structural containers with no listing of their own |
| `ModelPageModel` · `TechnologyPageTechnology` · `PersonPagePerson` | Content items — `AMC.Model` / `AMC.Technology` / `AMC.Person`, max 1 | **Yes** | One per wrapper type, 1:1 with its canonical item |

## Types deliberately not created

- **No dedicated home or about page type.** `/` and `/about` are `AMC.StandardContentPage` items composed from Page Builder widgets; hero copy, spec-strip numbers and section labels are widget content and widget properties, never page fields.
- **No people listing page type.** The leadership grid is a widget on `/about` that collects person pages by tree position.
- **No promotion type.** The two mega-panel promo tiles are `AMC.Card` items; a promotional band is a CTA widget over `AMC.CallToAction`.
- **No settings or configuration content type of any kind.** Presentation choices are widget properties; everything else is channel configuration.
- **No per-item story, gallery or quote type**, and no story, gallery or quote fields beyond those above. The gallery pair is a media-band widget selection; story and quote copy is shared.
- **No `slug` field on any reusable content type.** A URL belongs to a page item, not to a hub item.
- **No taxonomy-backed model or technology type, and no metric or media wrapper type.** Models and technologies are content items, series and role group are plain field values, numbers are `AMC.ModelFact` items or literal widget properties, and files are `AMC.Image` and `AMC.Video`.

### Shown in the design, deliberately not modelled

- The dark/light theme toggle and its tokens — a client preference held in the browser, not content.
- The cookie banner markup and its two buttons — not modelled at this phase.
- Header and footer chrome: the wordmark, the footer link columns, the AI-generated label, and the organization's legal and address data.
- Every interface label, including the powertrain tab labels — resource strings.
