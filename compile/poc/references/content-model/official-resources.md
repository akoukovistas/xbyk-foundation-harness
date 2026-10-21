# Official resources

> Bundled with the self-contained `design-content-model` skill.

The modeler and verifier stop rather than using tools, files, commands, network access, or
external knowledge (see their `Stopping behavior`) — **neither can fetch these pages at run
time.** They are listed here as the source the bundled rules were derived from, for whoever
maintains this skill:

- Content modeling overview: https://docs.kentico.com/guides/architecture/content-modeling
- Sequential content modeling guide: https://docs.kentico.com/guides/architecture/content-modeling/content-modeling-guide
- Start with business needs: https://docs.kentico.com/guides/architecture/content-modeling/content-modeling-guide/content-modeling-business-requirements
- Content modeling process: https://docs.kentico.com/guides/architecture/content-modeling/content-modeling-guide/content-modeling-process
- Structured and unstructured content: https://docs.kentico.com/guides/architecture/content-modeling/content-modeling-guide/structured-and-unstructured-content
- Store content: https://docs.kentico.com/guides/architecture/content-modeling/content-modeling-guide/store-content
- Store files: https://docs.kentico.com/guides/architecture/content-modeling/content-modeling-guide/store-files
- Model taxonomies: https://docs.kentico.com/guides/architecture/content-modeling/content-modeling-guide/model-taxonomies
- Design website content: https://docs.kentico.com/guides/architecture/content-modeling/content-modeling-guide/design-website-content
- Design page-based models: https://docs.kentico.com/guides/architecture/content-modeling/content-modeling-guide/design-page-based-content-model
- Design atomic models: https://docs.kentico.com/guides/architecture/content-modeling/content-modeling-guide/design-atomic-content-model
- General recommendations: https://docs.kentico.com/guides/architecture/content-modeling/content-modeling-guide/general-content-modeling-recommendations
- Model reusable content: https://docs.kentico.com/guides/architecture/content-modeling/model-reusable-content
- Model website content types: https://docs.kentico.com/guides/architecture/content-modeling/model-website-content-types
- Model website presentation components: https://docs.kentico.com/guides/architecture/content-modeling/model-website-presentation-components

When Xperience's content-modeling guidance changes, a maintainer re-reads the affected pages and
updates `references/xperience-rules.md`, the "Modeling and judge guidance" section of `SKILL.md`,
and `references/knowledge-pack.json`'s `officialSources`/policy fields by hand — there is no
automated sync. `SKILL.md`'s "Reference material (host-injected)" section is what actually reaches
the modeler and verifier; this file does not.

A model's output should still cite the exact official URLs that informed each decision (drawn from
the list above via the host-injected rules, not fetched) and record which `knowledge-pack.json`
version was in effect, so a later reviewer can tell whether a decision predates a docs change.
