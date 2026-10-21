# Presentation and governance - Northwind Bikes

## Page Builder

- Two page templates: `Northwind.Templates.Home` and `Northwind.Templates.Inner`.
- One section: `Northwind.Sections.SingleColumn`, registered as the default section.
- Two widgets: `Northwind.Widgets.Hero` (home only) and `Northwind.Widgets.RichText`.
- Default composition is authored once on the template, not per page.

## Styling

TailwindCSS v4, CSS-first. Tokens come from the `:root` block of
`build_resources/html_design/design/css/site.css` and go into the `@theme` block of
`Northwind.Web/Assets/css/site.css`. The compiled stylesheet is committed.

## Acceptance checks

- The solution builds with no errors after every change the stage makes, with 0 warnings treated as errors.
- The CI repository declares exactly one website channel NorthwindWeb with 3 published page items.
- SEORouteKey is populated and unique on all 3 page items and matches the route keys home, about and contact.
- Every route answers 200 with a non-empty, unique title and html lang en-US, and /sitemap.xml lists all 3.
- Exactly 3 Northwind.Article items exist, one per page, and each page references exactly one of them.
- No reusable content type has a slug field, and no route is derived from a reusable item.
- /robots.txt names the sitemap and /sitemap.xml lists exactly 3 URLs, all returning 200.
- No widget property holds more than 120 characters of body copy; every paragraph comes from a content item.
- The workshop telephone number and email address on /contact appear exactly once each, verbatim from the source copy.
- Zero serious or critical accessibility violations on /, /about and /contact.
- The site reads as the Northwind Bikes brand: the typography, the colour palette and the section order follow the static design.
