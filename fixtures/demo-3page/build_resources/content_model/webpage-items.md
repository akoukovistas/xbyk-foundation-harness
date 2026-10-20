# Web page items - NorthwindWeb

| Order | Route key | Path | Title | Page type | Template | Canonical item |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `home` | `/` | Northwind Bikes - bicycles built for the long way round | `Northwind.Page` | `Northwind.Templates.Home` | `ArticleHome` |
| 2 | `about` | `/about` | About Northwind Bikes | `Northwind.Page` | `Northwind.Templates.Inner` | `ArticleAbout` |
| 3 | `contact` | `/contact` | Contact Northwind Bikes | `Northwind.Page` | `Northwind.Templates.Inner` | `ArticleContact` |

All three are published in `en-US`, all three are in the sitemap, none is a container.
`about` and `contact` are children of `home`. The sibling order above is the navigation order;
a page created without an explicit order lands first, which is a defect.
