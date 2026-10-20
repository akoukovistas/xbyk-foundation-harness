// New-PromptValueMap and New-RequirementBullet (POC scripts/modules/workspace.psm1): the contract's standard {{NAME}}
// values, computed from a resolved stage spec. Callers add the slots only they know (gate results, changed files).
import { getPropertyValue, psArray, psEquals, psIn, psString } from '../core/json.ts';
import { sortUniqueText } from '../core/text.ts';
import type { PromptValues } from './expand.ts';

/**
 * Sets a value the way a PowerShell hashtable does: keys match without regard to case, and an existing key keeps its
 * spelling and position.
 */
export function setPromptValue(map: Map<string, unknown>, name: string, value: unknown): void {
  const upper = name.toUpperCase();
  const existing = [...map.keys()].find((key) => key.toUpperCase() === upper);
  map.set(existing ?? name, value);
}

/** One markdown bullet per acceptance item - `- **id** (gate, severity): text` - in the order the spec states them. */
export function newRequirementBullet(acceptance: readonly unknown[]): string {
  if (acceptance.length === 0) return '(no acceptance items)';
  return acceptance
    .map((item) => {
      const field = (name: string) => psString(getPropertyValue(item, name));
      return `- **${field('id')}** (${field('gate')}, ${field('severity')}): ${field('text')}`;
    })
    .join('\n');
}

const THEME_TOGGLE_ON = 'The source site has a light/dark theme toggle, so build one: dark mode is a `data-theme` attribute on `<html>`, every colour is defined for both themes, and the choice survives a reload.';
const THEME_TOGGLE_OFF = 'The source site has no theme toggle, so build none: no toggle button, no dark theme, no `data-theme` switching. Never add chrome the source does not have.';
const THEME_TOGGLE_UNKNOWN = 'Build a light/dark theme toggle only if the source design (`build_resources/html_design/`) has one; never add chrome the source does not have. If it has one, dark mode is a `data-theme` attribute on `<html>` and every colour is defined for both themes.';

// `switch ($value) { $true {...} $false {...} default {...} }`: a boolean or its string form matches, anything else
// takes the default, and an array is switched element by element.
function themeToggle(value: unknown): unknown {
  const one = (item: unknown) => {
    if (item === true || (typeof item === 'string' && item.toLowerCase() === 'true')) return THEME_TOGGLE_ON;
    if (item === false || (typeof item === 'string' && item.toLowerCase() === 'false')) return THEME_TOGGLE_OFF;
    return THEME_TOGGLE_UNKNOWN;
  };
  if (!Array.isArray(value)) return one(value);
  const results = value.map(one);
  return results.length === 0 ? null : results.length === 1 ? results[0] : results;
}

/** The standard {{NAME}} values, in the POC's order, then `extra` added or overriding (keys without regard to case). */
export function newPromptValueMap(spec: unknown, extra: PromptValues = {}): Map<string, unknown> {
  const get = (name: string, fallback: unknown = null) => getPropertyValue(spec, name, fallback);
  const channels = psArray(get('channels', []));
  let primaryChannel: unknown = channels.find((c) => psEquals(getPropertyValue(c, 'portRole'), 'primary')) ?? null;
  if (!primaryChannel && channels.length > 0) primaryChannel = channels[0];
  const secondChannel = channels.find((c) => psEquals(getPropertyValue(c, 'portRole'), 'secondary')) ?? null;

  const routes = psArray(get('routes', []));
  const archetypes = sortUniqueText(routes.map((r) => {
    const archetype = getPropertyValue(r, 'archetype');
    return archetype === null ? null : psString(archetype);
  }));
  const languages = psArray(get('languages', [])).map((l) => getPropertyValue(l, 'culture'));
  const contentModelDocs = psArray(get('contentModelDocs', []));
  const designFiles = psArray(get('designFiles', []));
  const locations = psArray(get('locations', []));
  const acceptance = psArray(get('acceptance', []));
  const judgeItems = acceptance.filter((item) => psIn(getPropertyValue(item, 'gate'), ['judge', 'runtime-judge']));

  const invariants = psArray(get('invariantsFromPreviousStages', []))
    .slice(0, 10)
    .map((invariant) => `- ${psString(invariant)}`)
    .join('\n');

  const map = new Map<string, unknown>([
    ['BRAND', psString(get('brand'))],
    ['PREFIX', psString(get('prefix'))],
    ['STAGE_ID', psString(get('stageId'))],
    ['STAGE_NUMBER', psString(get('stageNumber'))],
    ['SOURCE_URL', psString(get('sourceUrl'))],
    ['PRIMARY_LANGUAGE', psString(get('primaryLanguage'))],
    ['LANGUAGES', languages.map(psString).join(', ')],
    ['CHANNEL_CODE', psString(getPropertyValue(primaryChannel, 'codeName'))],
    ['CHANNEL_NAME', psString(getPropertyValue(primaryChannel, 'displayName'))],
    ['CHANNEL_ORIGIN', psString(getPropertyValue(primaryChannel, 'origin'))],
    ['SECOND_CHANNEL_CODE', psString(getPropertyValue(secondChannel, 'codeName', '(none)'))],
    ['SECOND_CHANNEL_NAME', psString(getPropertyValue(secondChannel, 'displayName', '(none)'))],
    ['SECOND_CHANNEL_ORIGIN', psString(getPropertyValue(secondChannel, 'origin', '(none)'))],
    ['ROUTE_COUNT', String(routes.length)],
    ['ARCHETYPE_COUNT', String(archetypes.length)],
    ['CONTENT_MODEL_DOCS', contentModelDocs.length > 0
      ? contentModelDocs.map((doc) => `- \`build_resources/content_model/${psString(doc)}\``).join('\n')
      : '(none for this stage)'],
    ['DESIGN_FILES', designFiles.length > 0
      ? designFiles.map((file) => `- \`build_resources/html_design/${psString(getPropertyValue(file, 'file'))}\` (${psString(getPropertyValue(file, 'archetype'))})`).join('\n')
      : '(none for this stage)'],
    ['LOCATION_COUNT', String(locations.length)],
    ['SEARCH_SCOPE', psString(get('search.scope', '(no search in this stage)'))],
    ['SEED_TERMS', psArray(get('search.seedTerms', [])).map(psString).join(', ')],
    ['THEME_TOGGLE', themeToggle(get('themeToggle'))],
    ['REQUIREMENTS', newRequirementBullet(acceptance)],
    ['ACCEPTANCE_JUDGE', newRequirementBullet(judgeItems)],
    ['CARRIED_INVARIANTS', invariants || '(none - this is the first graded stage)'],
  ]);

  const extras = extra instanceof Map ? [...extra.entries()] : Object.entries(extra);
  for (const [key, value] of extras) setPromptValue(map, key, value);
  return map;
}
