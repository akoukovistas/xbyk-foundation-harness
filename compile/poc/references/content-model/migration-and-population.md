# Migration-aware modeling and content population

> Bundled with the self-contained `design-content-model` skill.

## Select the operating mode

### Greenfield

Start from business needs and representative evidence. There is no obligation to reproduce a legacy structure.

### Reconstruction

Infer an initial model from an existing public site or designs. Use bounded Playwright/browser evidence to find recurring meaning, page archetypes, assets, metadata, and interactions. Treat visible structure as evidence, not as the target schema, and do not copy proprietary wording into generated demo content.

### Migration

Do not run a greenfield modeling exercise in isolation. A target-model decision is incomplete until its source data and transformations are understood. Coordinate with the migration skills/toolkit and produce the target model plus source-to-target mappings together.

For each migrated source class/type record:

- source platform, type, field, data shape, usage count, languages, and representative samples;
- target semantic entity, Xperience type/field, selector, schema, taxonomy, or deliberate discard;
- transformation, normalization, split, merge, HTML cleanup, link/asset rewrite, and default-value rules;
- identity and reference resolution strategy;
- validation counts and reconciliation rules;
- unsupported or ambiguous source patterns requiring review.

Improve legacy mistakes only when the data can be transformed safely and traceably. Never propose a cleaner target model without describing how existing items reach it. Inline/widget-heavy source content may need extraction rules, retained compatibility structures, or a staged migration rather than immediate atomization.

## Population is part of model validation

Do not postpone all content creation until the model is “finished.” Define and preferably create a small representative slice that exercises:

- required and optional fields;
- assets and alt text;
- taxonomy assignments;
- one-to-one and multi-item selectors;
- cross-block references available at that point;
- primary language plus one variant when localization is in scope;
- draft, approval, publish, and read-back behavior.

Creation success alone is insufficient. Read items back and verify selectors, variants, assets, and field values.

## Hydration plan contract

`hydration-plan.json` should contain:

- model revision and source evidence revision;
- content type and block order;
- assets and taxonomy prerequisites;
- representative and final target item counts;
- source records or generation briefs per item;
- locale and fallback expectations;
- references expressed as stable logical keys before IDs exist;
- dependency graph and topological creation order;
- publish order and workflow expectations;
- idempotency/upsert keys;
- validation and reconciliation checks;
- rights, attribution, and synthetic-content labels;
- unresolved source gaps and fallback policy.

Recommended execution order:

1. reusable schemas/types and taxonomies;
2. asset items;
3. reusable items with no outgoing references;
4. dependent reusable items, then patch references if required;
5. website pages and Page Builder configuration;
6. language variants and publication;
7. read-back and rendered-site validation.

Use `xbyk manage` or the available Management API tooling for creation and read-back. Discover commands and capabilities rather than assuming them. Preserve exact failures in the session state and never infer that sibling operations are unsupported from one endpoint failure.

## Handoff boundaries

The skill should produce a model and hydration plan that are good enough to implement and verify, not claim to eliminate administrator review. The handoff must identify:

- decisions confirmed from evidence;
- assumptions and confidence;
- source transformations still requiring migration code;
- population operations tested and untested;
- model details to verify in Xperience administration;
- safe next commands for model creation, code generation, population, and read-back.
