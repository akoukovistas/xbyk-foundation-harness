# Presentation and governance - Northwind Bikes

## Page Builder

- Two page templates: `Northwind.Templates.Home` and `Northwind.Templates.Inner`.
- One section: `Northwind.Sections.SingleColumn`, registered as the default section so a new
  editable area starts themed rather than unstyled.
- Two widgets: `Northwind.Widgets.Hero` (home only) and `Northwind.Widgets.RichText`.
- Default composition is authored once on the template, not per page.

## Styling

TailwindCSS v4, CSS-first. Tokens come from the `:root` block of
`build_resources/html_design/design/css/site.css` and go into the `@theme` block of
`Northwind.Web/Assets/css/site.css`. The compiled stylesheet is committed.

## Verifiable acceptance checks

1. Exactly one website channel, `NorthwindWeb`, bound to the primary origin.
2. Exactly three published page items in that channel, in the order home, about, contact.
3. `SEORouteKey` populated and unique on all three, matching `home`, `about`, `contact`.
4. Every route answers 200 with a unique, non-fallback `<title>` and `<html lang="en-US">`.
5. `/robots.txt` names the sitemap and `/sitemap.xml` lists exactly the three routes.
6. Each page renders its `Northwind.Article` body; no widget property carries a paragraph of copy.
7. No internal URL is hand-typed in any view, widget property or content field.
8. The body and heading font stacks match the design stylesheet.
9. Zero serious or critical accessibility violations on all three routes in both themes.
10. `pwsh scripts/verify.ps1` is green.
