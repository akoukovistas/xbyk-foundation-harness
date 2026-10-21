# Content types - Northwind Bikes

## Northwind.SEOFields (reusable field schema)

| Field | Data type | Notes |
| --- | --- | --- |
| `SEOTitle` | text (60) | Falls back to the page title when empty |
| `SEODescription` | text (160) | |
| `SEORouteKey` | text (100) | Required, unique per channel, identical across channels |
| `SEONoIndex` | boolean | Excludes the page from the sitemap and adds a robots meta |
| `SEOCanonicalOverride` | text (400) | Empty means the page's own URL |

A reusable field schema accepts only text, long text, rich text and taxonomy fields, so the social image lives on
`Northwind.Article` (`ArticleSocialImage`), not here.

## Northwind.TeaserFields (reusable field schema)

| Field | Data type | Notes |
| --- | --- | --- |
| `TeaserHeading` | text (120) | |
| `TeaserSummary` | text (300) | |

The teaser image is an asset and therefore lives on `Northwind.Article` (`ArticleTeaserImage`), not in the schema.

## Northwind.Page (page type)

Uses `Northwind.SEOFields`. Page Builder enabled. Fields:

| Field | Data type | Notes |
| --- | --- | --- |
| `PageTitle` | text (200) | The `<h1>` and the document title |
| `PageContent` | content item reference | Exactly one `Northwind.Article` |

## Northwind.Article (reusable content type)

Uses `Northwind.TeaserFields`. Fields:

| Field | Data type | Notes |
| --- | --- | --- |
| `ArticleHeading` | text (200) | |
| `ArticleBody` | rich text | The page copy, taken verbatim from `content_source/` |
| `ArticleSection` | taxonomy (`northwind.section`) | Optional |
| `ArticleTeaserImage` | asset | Optional; the teaser image the schema cannot hold |
| `ArticleSocialImage` | asset | Optional; the Open Graph image the schema cannot hold |
