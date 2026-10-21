# Content model: Northwind Studio

Source `.scratch/crawl`, 7 pages (en), https://www.northwind-studio.example/. Namespace `Northwind`.

Northwind Studio is a product design studio. The site presents its services, its team and its journal, and invites
product teams to start a project.

## Languages
| Code | Display name | Culture | Role |
|---|---|---|---|
| `en` | English | `en-US` | default (the crawled pages) |
| `cs` | Czech | `cs-CZ` | second (site offers `/cs/`) |

## Reusable field schemas
### `Northwind.Seo` – search and sharing metadata; attached to: `Northwind.Home`, `Northwind.ContentPage`, `Northwind.ServicesSection`, `Northwind.ServicePage`, `Northwind.JournalPost`
| Field | Data type | Form component | Required | Note |
|---|---|---|---|---|
| `SeoTitle` | Text | Text input | no | Browser tab title; under 60 characters |
| `SeoDescription` | Long text | Text area | no | One or two sentences for search results |
| `SeoImage` | Pages and reusable content | Combined content selector (`Northwind.Image`, max 1) | no | Picture shown when the page is shared |

## Reusable content types
### `Northwind.Image` – every raster picture; seen: hero, team band, 2 pages; schemas: –
| Field | Data type | Form component | Required | Guidance | Validation |
|---|---|---|---|---|---|
| `ImageFile` | Content item asset | Asset uploader | yes | Upload the picture | – |
| `ImageShortDescription` | Text | Text input | yes | Alternative text describing what the picture shows | MaximumLength 200 |

### `Northwind.Service` – one service the studio sells; seen: services list, home cards (3); schemas: –
| Field | Data type | Form component | Required | Guidance | Validation |
|---|---|---|---|---|---|
| `ServiceName` | Text | Text input | yes | Shown as the card heading; keep under 60 characters | MaximumLength 60 |
| `ServiceSummary` | Long text | Text area | yes | One sentence shown on cards | MaximumLength 200 |
| `ServiceImage` | Pages and reusable content | Combined content selector (`Northwind.Image`, max 1) | no | Landscape picture, 3:2 | – |
| `ServiceFormat` | Text | Dropdown (On-site, Remote) | no | How the service is delivered | – |

## Page types
| Page type | Role | Example URLs | Count | Allowed children | Templates | Own fields (beyond SEO schema) |
|---|---|---|---|---|---|---|
| `Northwind.Home` | home | `/` | 1 | – | `Northwind.HomeTemplate` | – |
| `Northwind.ContentPage` | content | `/about/`, `/contact/` | 2 | – | `Northwind.ContentTemplate` | – |
| `Northwind.ServicesSection` | container | `/services/` | 1 | `Northwind.ServicePage` | – (lists children) | – |
| `Northwind.ServicePage` | detail | `/services/consulting/`, `/services/training/` | 2 | – | – | `ServicePageService` (→ `Northwind.Service`, max 1) |
| `Northwind.JournalPost` | detail | `/journal/*` | 1 | – | – | `JournalPostTitle`, `JournalPostDate`, `JournalPostText` |
| `Northwind.NavigationItem` | navigation | `/Navigation_menu/*` | 4 | `Northwind.NavigationItem` | – | `NavigationItemName`, `NavigationItemLink` |

## Page templates
### `Northwind.HomeTemplate` – for `Northwind.Home`; seen: `/`, 1
Fixed regions (top to bottom): header from navigation items · [editable area `Main`] · footer
| Editable area | Default section | Allowed sections | Allowed widgets |
|---|---|---|---|
| `Main` | `Northwind.SingleColumnSection` | any | any |
Properties: none

### `Northwind.ContentTemplate` – for `Northwind.ContentPage`; seen: `/about/`, `/contact/`, 2
Fixed regions (top to bottom): page title · [editable area `Main`]
| Editable area | Default section | Allowed sections | Allowed widgets |
|---|---|---|---|
| `Main` | `Northwind.SingleColumnSection` | any | any |
Properties: none

## Taxonomies
| Taxonomy | Tags seen on site | Applied to |
|---|---|---|
| `Northwind.Topic` | Research, Interface design, Training | `Northwind.Service` |

## Content folders
| Folder path | Holds | Note |
|---|---|---|
| `/Images` | `Northwind.Image` | |
| `/Services` | `Northwind.Service` | |

## Sections
| Section | Layout | Properties |
|---|---|---|
| `Northwind.SingleColumnSection` | one zone | `Theme` (Text, Dropdown Light/Dark) |
| `Northwind.TwoColumnSection` | two equal zones | `Theme` |

## Widgets
| Widget | Shows type (selector) or own content | Properties |
|---|---|---|
| `Northwind.HeroImageWidget` | own content | `Image` (→ `Northwind.Image`, max 1), `Text`, `Subtext`, `ButtonText`, `ButtonUrl`, `Theme` |
| `Northwind.ServicesWidget` | `Northwind.Service` via Combined content selector (max 6) | `Heading` (Text) |
| `Northwind.CTAButton` | own content | `Text`, `Url`, `OpenInNewTab` |

## Diagram
```mermaid
classDiagram
    class Image { ImageFile asset; ImageShortDescription text }
    class Service { ServiceName text; ServiceSummary text }
    class Seo { <<schema>> SeoTitle text }
    class ServicePage { ServicePageService reference }
    Service --> Image : ServiceImage
    ServicePage --> Service : ServicePageService
```

## Assumptions
- The journal has more posts than the one captured; one page type covers them.
