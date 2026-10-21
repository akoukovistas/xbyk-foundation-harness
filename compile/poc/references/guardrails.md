# Demo-build guardrails

Hard rules for every demo built with this pipeline. The validation stage audits each one; violations
are findings, not style choices.

## 1. Content-item-first

Any data that appears more than once, or represents a business object — product, rate, plan, promo,
CTA, testimonial, team member, article, logo-with-link — MUST be a reusable content item referenced
from widgets via a content item / combined content / page selector property. Widget properties hold
only **layout choices** (variant, columns, alignment, toggle) and **genuinely one-off copy**.
`RUN_DIR/content-model/artifacts/CONTENT-MODEL.json`'s `pageBuilder.widgets` is the design-time form
of this rule; once authoring has completed PAGE-PLAN, its `Content refs` column is where a violation
shows. Mapping onto an existing foundation type that already fits is preferred over creating a
semantically-duplicate new one — `CONTENT-MODEL-MAPPING.md`'s **Map** disposition is the auditable
form of that choice.

## 2. Selectors are not risky

Selector form components work through the management API. One endpoint's
failure proves nothing about sibling endpoints or component families — before avoiding any component,
run one real call and record the transcript in the capability manifest (rules R1/R3) — a `--dry-run`
sends nothing and proves nothing.

## 3. Asset mandate

Every demo demonstrates the DAM: every row of DESIGN-SPEC's image manifest becomes a generated (or
provided) file uploaded via `xbyk manage assets upload` and referenced from a content item. CSS
gradients, inline SVG in views, or data-URIs standing in for a manifest image are validation failures.

## 4. Interaction baseline

Every behavior listed in DESIGN-SPEC's component inventory must actually work on the live site — nav
dropdowns open, accordions toggle, carousels advance, forms validate and submit. A static
approximation of an interactive design element fails validation. Screenshot similarity is not
acceptance; the interactions script is.

## 5. Links via selectors

Internal links are stored as page-selector (or URL-selector) references, never hand-typed URL strings
in text properties — hand-typed slugs silently break when a page moves.

## Downgrades

Deviating from any rule requires a numbered entry in the owning artifact's downgrade log with the
evidence transcript (rule R4). Silent downgrades — shipping the fallback without recording it — are
the failure mode this pipeline exists to prevent.
