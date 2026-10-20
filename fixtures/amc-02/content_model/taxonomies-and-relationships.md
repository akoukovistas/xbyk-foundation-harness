# Taxonomies and relationships

Three taxonomy groups, 15 terms.

## Taxonomy groups

| Group | Structure | Terms (display · codename) | Used by |
| --- | --- | --- | --- |
| `AMCTopic` | Hierarchical | Company·`company` → Markets·`markets`, Manufacturing·`manufacturing`; Technology·`technology` → Battery·`battery`, Platform·`platform`, Powertrain·`powertrain`, Charging·`charging` | `ModelTopics`, `TechnologyTopics`, `Topics` |
| `AMCPowertrain` | Flat | Electric·`electric`, Super Hybrid·`super-hybrid` | `ModelPowertrain`, `TechnologyPowertrains` |
| `AMCMarket` | Hierarchical | Global·`global`; Europe·`europe` | `MarketPriceMarket`, `NavigationSectionMarkets` |

All eight `AMCTopic` terms are created even though four of them label nothing yet: the group is hierarchical, and a half-entered hierarchy is worse than an unused term. `AMCMarket` exists from this phase because `MarketPriceMarket` is required exactly-1 and this design prints five prices. The four technology topic terms double as the technology hero eyebrow — the eyebrow is the first term of `TechnologyTopics`, not a field.

Model series (`horizon`, `meridian`) and person role group (`leadership`, `engineering`, `regional`) are **plain field values, not taxonomies**: nothing filters or aggregates on them.

## Relationships

| From | To | Cardinality | Purpose |
| --- | --- | --- | --- |
| `AMC.ModelPage.ModelPageModel` | `AMC.Model` | 1, required | The wrapper's whole payload |
| `AMC.TechnologyPage.TechnologyPageTechnology` | `AMC.Technology` | 1, required | The wrapper's whole payload |
| `AMC.PersonPage.PersonPagePerson` | `AMC.Person` | 1, required | The wrapper's whole payload |
| `AMC.Model.ModelFeaturedTechnology` | `AMC.Technology` | 0..1 | The single inline technology link in the model hero |
| `AMC.Model.ModelPriceRows` | `AMC.MarketPrice` | 1..n (1 here) | The *from* price |
| `AMC.Model.ModelKeyFacts` | `AMC.ModelFact` | 1..n (2 here) | Hero fact cells |
| `AMC.Model.ModelHeroImage` · `ModelFeatureImage` | `AMC.Image` | 0..1 each | Hero and full-bleed feature imagery |
| `AMC.Technology.TechnologyHeroImage` | `AMC.Image` | 1 | — |
| `AMC.Person.PersonPortrait` · `PersonDetailImage` | `AMC.Image` | 1 each | Card portrait and detail hero |
| `AMC.MarketPrice.MarketPriceMarket` | `AMCMarket` term | 1, required | Which market the amount applies to |
| `AMC.HeroBanner.HeroBannerImage` · `HeroBannerVideo` · `HeroBannerCta` | `AMC.Image` · `AMC.Video` · `AMC.CallToAction` | 0..1 each | — |
| `AMC.Video.VideoPoster` | `AMC.Image` | 1 | — |
| `AMC.Card.CardImage` · `CardLink` | `AMC.Image` · a page in this channel | 1 each | Mega-panel promo tile |
| `AMC.CallToAction.CallToActionPrimaryTarget` · `CallToActionSecondaryTarget` | a page in this channel | 0..1 each | — |
| `AMC.NavigationSection.NavigationSectionLinks` · `NavigationSectionMarkets` | pages in this channel · `AMCMarket` terms | 1..n each | Mega-panel column links and scope |

Canonical items hold **no page reference of any kind**: a page selector is scoped to one channel, so a shared item cannot carry one. Everything that does hold one — the three wrappers, `AMC.Card`, `AMC.CallToAction`, `AMC.NavigationSection` — is authored once per channel.

## Retrieval rules

| Surface | Query |
| --- | --- |
| Home model grid | `AMC.ModelPage` under `/models`, tree order, all five, three columns; the powertrain tabs filter the rendered set on the canonical item's `ModelPowertrain` |
| Home technology grid | `AMC.TechnologyPage` under `/technology`, tree order, **first three only**. `AMC charging` is last in the tree and therefore absent from the grid; nothing is flagged, hidden or excluded by a field |
| Home feature blocks | One hand-picked `AMC.ModelPage` each, plus the canonical item's `ModelFeatureImage` for the full-bleed image |
| `/about` leadership grid | `AMC.PersonPage` under `/about`, tree order, all four, four columns — collected by **tree position**, not by role group |
| Mega panels | `AMC.NavigationSection` filtered on `NavigationSectionPanel`, ordered by `NavigationSectionOrder`; one `AMC.Card` promo tile per panel |
| Any card | `AMC.TeaserFields` on the page wrapper — never the canonical item. A card is a projection of a page |
| Detail pages | The host page's wrapper reference resolved to its canonical item, plus the shared `AMC.StorySection` and `AMC.Quote` items selected in the widgets |
| Prices | The `ModelPriceRows` row whose `MarketPriceMarket` is `europe` |

## Vocabularies deliberately not created

- **No vocabulary for models or technologies** — they are content items with pages; a term cannot carry a lede, an image or a price.
- **No vocabulary for series, role group, spec labels, image kind or section variant** — series and role group are field values; the rest are widget properties or resource strings.
- **No market term beyond `global` and `europe`** — only prices and navigation scope need a market, and both are European or global here.
