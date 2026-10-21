# Content model evaluation rubric

> Bundled with the self-contained `design-content-model` skill.

A model passes only when it has no critical findings, no scored category at zero, and at least 20/24 points.

The model score is necessary but not sufficient. A guided or automated modeling run must also pass the workflow gate below.

Score each category 0 (missing/incorrect), 1 (partial), or 2 (complete):

1. Business-goal and journey alignment.
2. Evidence grounding and assumption separation.
3. Semantic-model coherence.
4. Namespace, type, field, schema, and component naming.
5. Xperience data type/form component implementability.
6. Relationship fields, selectors, cardinality, and connectivity.
7. Storage, reuse, asset, and taxonomy decisions.
8. Localization and AIRA readiness.
9. Editable SEO and accessibility metadata.
10. Governance, ownership, lifecycle, and editor guidance.
11. Template/section/widget separation of concerns.
12. Complete structured output and official-source citations.

## Critical formal checks

- Website channel has page types.
- Every content type name is namespaced and every field is prefixed.
- Every referenced reusable field schema exists and is used by at least three types unless justified.
- Every relationship resolves to an actual `contentitemreference`/`webpages` field and existing target.
- Reusable content uses Combined content selector; Page selector is reserved for website-page links.
- `contentitemasset` appears only on dedicated reusable asset types.
- Page types expose editable SEO title, description, canonical URL, and no-index fields.
- Standard image assets have alt text and AIRA optimization declarations.
- Every text field declares translation and AIRA behavior.
- Every section has layout, spacing, background/theme, width, anchor, and responsive controls.
- Every content-displaying widget has a selector, type classification, design/display properties, and complete field mappings.
- No content type or field models a visual location such as HomepageHero or SidebarText.

## Workflow gate

Fail the workflow even when the model scores 20/24 if any critical workflow check fails:

- Requirements, assumptions, and a channel choice are visible before technical detail. With no channel requirement, the default is website-only.
- Every relationship records an implementation choice: controlled selector, taxonomy, derived query, or relationship content type.
- Review output includes an implementation summary and does not claim a relationship is valid until its prototype is verified.
- Every timeout, tool error, missing response, and skipped validation is recorded as failed or blocked. No dependent step advances under an implied pass.
- The approach decision includes evidence; atomic modeling is not the unexamined default.
- A searchable HTML review artifact exists for a medium or large model; Mermaid alone is insufficient.
- Greenfield, reconstruction, and migration modes are distinguished. Migration includes source-to-target and transformation planning.
- A hydration plan exists and representative content creation/read-back proves each reference payload before broad population, or explicitly marks the capability untested.
- The handoff states open questions, assumptions, deferred decisions, administration checks, and the good-enough stopping boundary.

For non-interactive runs, `reviewStatus: "assumed"` is acceptable; omitted review state is not. Questions and confidence must remain visible.
