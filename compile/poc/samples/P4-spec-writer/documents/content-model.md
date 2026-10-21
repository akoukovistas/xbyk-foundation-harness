# English brochure site content model

The complete content model of the *Lumen Works* channel in English (`en-US`): 13 designed pages
served from 13 routes, three canonical types with thin page wrappers, and the Page Builder inventory
that composes them.

| Document | Purpose |
| --- | --- |
| [content-types.md](content-types.md) | Reusable field schemas, canonical types, reusable types, page types, and the types deliberately not created |
| [content-items.md](content-items.md) | Item code names and counts, assets, the load-bearing literals, authoring order |
| [webpage-items.md](webpage-items.md) | The channel tree, all 13 page items, URL and routing rules |
| [taxonomies-and-relationships.md](taxonomies-and-relationships.md) | Taxonomy groups and terms, every reference between types, retrieval rules |
| [presentation-and-governance.md](presentation-and-governance.md) | Templates, sections, widgets, per-page composition, ownership, acceptance checks |

## Model principles

- **Canonical item plus page wrapper.** Facts and body live on a reusable type in the Content hub; a
  thin page type in the channel tree references it 1:1 (required, max 1).
- **A card is a projection of a page, not a copy.** Service and article cards read `Lumen.TeaserFields`
  off the page wrapper, never the canonical item, so a grid and a detail page cannot disagree.
- **Canonical items never reference a page.** A page selector is scoped to one channel, so a shared
  item cannot hold one. Anything holding a page reference is authored per channel.
- **Presentation is a widget property, not a content field.** Variant, column count, surface and
  image side are widget properties.
- **Copy is bound, never retyped.** Every body and summary field names the `content_source/` section
  it is authored from. No paragraph of source copy appears in these documents.
- **Every field is stored per language variant.** There is no per-field "shared across languages"
  switch; culture-shared values are an authoring rule, never a platform guarantee.
- **A design filename is not a route slug.** Slugs come from the page name; design filenames and
  asset filenames carry no authority over routes or item code names.
