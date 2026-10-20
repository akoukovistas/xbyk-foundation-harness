// The minimum Playwright spec set per stage, cumulative. The prose version, with skeletons, is
// stages/reference/required-specs.md, which the harness copies into the workspace for the builder;
// test/required-specs.test.mjs asserts that every file named here is named there too, so the two cannot
// drift apart.

/** Files a stage adds. A stage requires its own plus every earlier stage's. */
export const SPECS_ADDED_BY_STAGE = {
  '02': [
    'routes.page.spec.ts',
    'chrome.page.spec.ts',
    'seo.page.spec.ts',
    'render.page.spec.ts',
    'accessibility.a11y.spec.ts',
  ],
  '03': ['localization.page.spec.ts'],
  '04': ['channels.page.spec.ts'],
  '05': ['search.page.spec.ts', 'locations.page.spec.ts'],
  '06': ['admin-localization.page.spec.ts'],
};

/** The tables the harness renders; a spec reads routes, channels and languages only from these. */
export const GENERATED_TABLES = ['routes.ts', 'channels.ts', 'languages.ts'];

/** Every spec file that must exist by the end of `stageNumber`. */
export function requiredSpecs(stageNumber) {
  const wanted = [];
  for (const [stage, files] of Object.entries(SPECS_ADDED_BY_STAGE)) {
    if (stage <= String(stageNumber)) wanted.push(...files);
  }
  return wanted;
}

/** Stage 03 is skipped when no extra language was asked for; its spec is then not required. */
export function requiredSpecsForSpec(spec) {
  const stageNumber = String(spec?.stageNumber ?? '02');
  const localizationEnabled = spec?.localization?.enabled !== false;
  const files = requiredSpecs(stageNumber);
  return localizationEnabled ? files : files.filter((file) => file !== 'localization.page.spec.ts');
}
