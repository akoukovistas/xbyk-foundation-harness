# Web page items - NorthwindWeb

One channel, *Northwind Bikes*, primary language `en-US`. Every designed page is a page item; there are no
structural container nodes.

## Channel tree

```
Northwind Bikes (en-US) - northwind-bikes.example   channel code name NorthwindWeb
/            Northwind Bikes          Northwind.StandardContentPage
├── about    About Northwind Bikes    Northwind.StandardContentPage
└── contact  Contact Northwind Bikes  Northwind.StandardContentPage
```

## Page items

| Path | Route key | Page type | Template | Name | Notes |
| --- | --- | --- | --- | --- | --- |
| `/` | `home` | `Northwind.StandardContentPage` | `.Templates.Home` | Northwind Bikes | No breadcrumb; Copy: `home.md`; Design: `design/home.html` |
| `/about` | `about` | `Northwind.StandardContentPage` | `.Templates.Inner` | About Northwind Bikes | Copy: `about.md`; Design: `design/about.html` |
| `/contact` | `contact` | `Northwind.StandardContentPage` | `.Templates.Inner` | Contact Northwind Bikes | Copy: `contact.md`; Design: `design/contact.html` |

`about` and `contact` are children of `home`. The sibling order above is the navigation order;
a page created without an explicit order lands first, which is a defect.
