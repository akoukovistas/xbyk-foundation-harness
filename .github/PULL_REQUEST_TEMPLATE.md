<!--
Thanks for contributing to the Xperience by Kentico foundation harness! Before opening this PR, read AGENTS.md
at the repository root for the layout and conventions. Fill in the sections that apply and delete the ones that don't.
-->

## Summary

<!-- What does this PR change, and why? -->

## Checklist

- [ ] `npm test`, `npm run typecheck` and `npm run check:provenance` pass.
- [ ] A carried-over (pinned) file changed only on purpose, with the reason recorded via `node tools/provenance.ts record`.
- [ ] A change to a contract shape (stage-spec, brief, pack manifest) updates the schema, every consumer and the golden fixture.
- [ ] Nothing here hardcodes Windows-only or macOS-only behaviour outside `src/platform/`.
