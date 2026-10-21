# Taxonomies and relationships

## Taxonomy groups

### `LumenCargoClass` — 3 terms

| Term | Applies to | Evidence |
| --- | --- | --- |
| `container` | `ServiceAlphaBargeLine` | `/services/alpha` eyebrow "Cargo class: container" |
| `bulk` | `ServiceBetaBulkTransfer` | `/services/beta` |
| `reefer` | `ServiceGammaColdChain` | `/services/gamma` |

Exactly one term per service, required. The term drives nothing visual at this stage; stage 05 uses
it as the search facet for the service family.

### `LumenTopic` — 4 terms

| Term | Applies to |
| --- | --- |
| `terminal` | `NewsArticleBratislavaReeferTerminal` |
| `fleet` | `NewsArticleSecondPushBoatHvo` |
| `river-conditions` | — |
| `service` | `NewsArticleBookingDeskSingleWindow` |

**No topic label, filter or chip appears anywhere on the source site.** These terms are inferred from
three article subjects and are a starting point for the editor, not migrated data. `river-conditions`
has no item and exists because the fourth captured article was about a river closure; leave it
unused rather than forcing an article into it.

## References between types

| From | Field | To | Cardinality | Why |
| --- | --- | --- | --- | --- |
| `Lumen.ServicePage` | `ServicePageService` | `Lumen.Service` | 1-1 required | Canonical item plus thin page wrapper: the item is channel-agnostic, the wrapper is the route |
| `Lumen.NewsArticlePage` | `NewsArticlePageArticle` | `Lumen.NewsArticle` | 1-1 required | Same pattern |
| `Lumen.Service` | `ServiceHeroImage` | `Lumen.ImageAsset` | 1-1 required | The hero image belongs to the service, not to the page that shows it |
| `Lumen.NewsArticle` | `NewsArticleImage` | `Lumen.ImageAsset` | 1-1 required | |
| every page type | `TeaserFieldsImage` | `Lumen.ImageAsset` | 0-1 | The card image, which may differ from the hero |
| `Lumen.VideoAsset` | `VideoAssetPoster` | `Lumen.ImageAsset` | 1-1 required | A video without a poster is a blank band before it plays |

**No reference points from a reusable item at a page.** A page selector is scoped to one channel, so
an item holding one cannot be shared — which is exactly what stage 04 needs these items to be.

## Retrieval rules

| Where | What is retrieved | How |
| --- | --- | --- |
| `/` services grid | `Lumen.ServicePage` under `/services` | Query by path and type, tree order, all three |
| `/` news teaser | `Lumen.NewsArticlePage` under `/news` | Query by path and type, `NewsArticlePublishedOn` descending, take 1 |
| `/services` | `Lumen.ServicePage` under `/services` | Query by path and type, tree order |
| `/news` | `Lumen.NewsArticlePage` under `/news` | Query by path and type, `NewsArticlePublishedOn` descending |
| `/locations` | every `Lumen.Terminal` | Query by type, `TerminalName` ascending |
| primary navigation | five fixed page references | A page selector on the navigation configuration, never hand-typed hrefs |

Every listing is **derived**, never an authored list. An authored list of children goes stale the
first time an editor adds a page and is the most common reason a new item does not appear.
