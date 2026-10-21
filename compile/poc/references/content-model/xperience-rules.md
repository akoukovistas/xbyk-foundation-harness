# Xperience modeling rules

> Bundled with the self-contained `design-content-model` skill.

## Storage and selectors

- Reusable business content belongs in Content hub with `useFor: "Reusable content"`.
- Routable website items use `useFor: "Pages"`.
- Structure follows actual ownership, lifecycle, reuse, channel, and query needs. Do not split content merely to maximize atomicity.
- Reusable references use `contentitemreference` + `Combined content selector` restricted to the permitted content types. The conservative default is optional and unordered; make requiredness or order explicit only when the requirement demands it.
- Internal page links use `webpages` + `Page selector`; external URLs use a text field with URL validation.
- Taxonomy is for soft, mutable categorization/filtering, not integrity. Use a controlled content reference for a direct relation, a query when the relation is derived, or a separate relationship content type when the link needs its own metadata, lifecycle, or governance.

## Assets

Create dedicated reusable types such as `ImageAsset`, `VideoAsset`, and `PdfDocumentAsset`. Only asset types contain `contentitemasset`. Standard image assets contain file, alt text, and taxonomy and enable AIRA image optimization/variants. Restricted assets disable transformations and include license and usage metadata.

## Naming

- Content type: `Namespace.PascalCase`; avoid reserved namespaces (`cms`, `om`, `content`) and presentation/location names.
- Semantic content type names are singular, editor-recognizable business concepts that answer “what is this?”; use names such as `Product`, `Service`, `CustomerStory`, `Campaign`, `Event`, `Article`, `Person`, or `Location` when supported by evidence.
- Reject generic storage or implementation labels such as `ContentAsset`, `ContentItem`, `ContentBlock`, `Component`, `Section`, `Module`, `GenericContent`, and `ReusableContent`. Split mixed content kinds into concrete concepts instead of hiding them behind an umbrella type.
- Dedicated binary asset types such as `ImageAsset` are technical exceptions owned by the Xperience mapping stage, not substitutes for business entities.
- Field: PascalCase, prefixed by its content type or reusable field schema (`ArticleTitle`, `SEODataMetaTitle`).
- Prefer full business terms over abbreviations.

## Reusable field schemas

Use for coherent field groups shared by at least three types or expected to be queried consistently. Define schemas before referencing them. Prefix schema fields globally. SEO fields commonly include meta title (max 60), description (max 160), canonical URL, no-index, and optional Open Graph metadata.

## Localization and AIRA

Every editor-facing text field declares whether it is translatable. Titles, summaries, descriptions, body copy, CTA labels, and alt text are normally translatable. Code names, identifiers, technical keys, external URLs, and invariant numbers are normally excluded from AIRA translations with a reason. Verify current AIRA capabilities against official documentation instead of inventing component-level support.

## Page Builder

Templates own overall page rendering. Sections own columns, gaps, spacing, backgrounds, width, anchors, and responsive behavior. Widgets own content selection, limited display variants, and visibility. Use semantic options (`Primary`, `Secondary`, `Small`, `Large`) rather than hex colors or pixels.

Every widget declares `ReferencedContent`, `StoredContent`, or `MixedContent`, explains the choice, and maps widget properties plus displayed/nested fields. Referenced business content requires a selector property. Do not duplicate reusable content as widget text.

`StoredContent` is valid for genuinely one-off composition-local content that has no independent owner, lifecycle, reuse, or query need. A generic widget is preferable to a speculative content type when editors only need controlled local copy. Record the decision and reassess if evidence later shows reuse.

## Editor experience

Every field includes a caption, concise instructions, useful tooltip, applicable validation, visibility logic, and correct form component. The model must support the actual editorial workflow, not merely satisfy a data schema.

Test editor experience with representative item creation and read-back during each business block when tooling is available. A technically legal field definition can still fail if selectors, assets, translations, or guidance make routine authoring impractical.
