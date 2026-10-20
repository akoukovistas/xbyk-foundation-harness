# English brochure site content model

The complete content model of the *AMC web* channel in English (`en-US`): 15 designed pages served from 17 routes, three canonical types with thin page wrappers, and the Page Builder inventory that composes them.

| Document | Purpose |
| --- | --- |
| [content-types.md](content-types.md) | Reusable field schemas, canonical types, reusable types, page types, and the types deliberately not created |
| [content-items.md](content-items.md) | Item code names and counts, assets, the load-bearing literals, authoring order |
| [webpage-items.md](webpage-items.md) | The channel tree, all 17 page items, URL and routing rules |
| [taxonomies-and-relationships.md](taxonomies-and-relationships.md) | Taxonomy groups and terms, every reference between types, retrieval rules |
| [presentation-and-governance.md](presentation-and-governance.md) | Templates, sections, widgets, per-page composition, ownership, acceptance checks |

## Model principles

- **Canonical item plus page wrapper.** Facts and body live on a reusable type in the Content hub; a thin page type in the channel tree references it 1:1 (required, max 1).
- **Canonical items never reference a page.** A page selector is scoped to one channel, so a shared item cannot hold one. Anything holding a page reference is authored per channel.
- **A card is a projection of a page, not a copy.** Model, technology and person cards read `AMC.TeaserFields` off the page wrapper.
- **Presentation is a widget property, not a content field.** Band colour, column count, image side and light or dark spec strips are widget properties.
- **Copy that is identical on every page of a kind is authored once.** The story block and closing quote of the 13 detail pages come from three `AMC.StorySection` and three `AMC.Quote` items, not from fields repeated per item.
- **Every field is stored per language variant.** There is no per-field "shared across languages" switch; culture-shared values are an authoring rule, never a platform guarantee.
- **A design filename is not a route slug.** Slugs come from the page name; design filenames and asset filenames carry no authority over routes or item code names.
- **Composition is per channel.** Two pages that look different are evidence of different Page Builder configuration, not of different content types.
