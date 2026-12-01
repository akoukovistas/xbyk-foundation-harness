// The home page gets a page content type of its own.
//
// A demo build's home page shared a generic type (StandardContentPage) with every inner page, so the admin's page tree
// showed it with a document icon, a workflow could not target it, and there was no home-only set of templates to switch
// between. P4 names each route's page type; this runs on stage 02's assembled spec, and later stages carry the naming
// forward (carry-routes.ts). The ci-xml gate's `homePageType` check and the stage 02 prompt hold the build to it.
import type { StageSpec } from '../spec/validate.ts';

type Route = StageSpec['routes'][number];
/** The schema's contentType (stage-spec.v2.schema.json); the TypeScript view of it names only three fields. */
interface ContentType { codeName: string; kind: string; displayName?: string; archetype?: string; expectedItemCount?: number; pageBuilder?: boolean }

export const HOME_PAGE_TYPE_TEXT = 'The home page has a page content type of its own, used by no other page, with the `xp-home` icon (`ci-xml/homePageType`).';
export const LANGUAGE_FLAGS_TEXT = 'Every content language has a flag icon, e.g. `xp-flag-united-kingdom` for en-GB (`ci-xml/languageFlags`).';

function isHome(route: Route): boolean {
  return route.archetype === 'home' && !route.parentRouteKey;
}

/**
 * Gives each channel's home route a page type no other route of that channel uses: the model's own home type when it
 * declares one (`<Prefix>.HomePage` or `<Prefix>.Home`), else `<Prefix>.HomePage`, added to the spec's content types.
 * Returns what changed.
 */
export function ownHomePageType(spec: StageSpec): string[] {
  const changed: string[] = [];
  const routes = spec.routes ?? [];
  const contentTypes = (spec.contentTypes ??= []) as ContentType[];
  for (const home of routes.filter(isHome)) {
    const others = routes.filter((route) => route !== home && route.channel === home.channel);
    const usedByOthers = new Set(others.map((route) => route.pageType));
    if (home.pageType && !usedByOthers.has(home.pageType)) continue;
    const declared = contentTypes.find((type) => type.kind === 'page' && /\.Home(Page)?$/.test(type.codeName) && !usedByOthers.has(type.codeName));
    const target = declared?.codeName ?? `${spec.prefix}.HomePage`;
    const shared = contentTypes.find((type) => type.codeName === home.pageType);
    if (!declared) {
      contentTypes.push({ codeName: target, displayName: 'Home page', kind: 'page', archetype: 'home', expectedItemCount: 1, pageBuilder: shared?.pageBuilder ?? true });
    }
    if (shared && typeof shared.expectedItemCount === 'number' && shared.expectedItemCount > 1) shared.expectedItemCount -= 1;
    const expected = spec.expected?.contentTypeCodeNames;
    if (Array.isArray(expected) && !expected.includes(target)) expected.push(target);
    changed.push(`${home.routeKey}: pageType ${home.pageType ?? '(none)'} -> ${target}`);
    home.pageType = target;
  }
  return changed;
}

interface AcceptanceItem { id: string; text: string; gate: string; check?: string; severity: 'blocker' | 'minor' }

/** Adds the minor admin-polish items (home page type, language flags) to a stage spec that has none for them. */
export function injectAdminAcceptance(spec: StageSpec): string[] {
  const items = ((spec.acceptance ??= []) as AcceptanceItem[]);
  const stageNumber = String(spec.stageNumber);
  const added: string[] = [];
  for (const [check, text] of [['homePageType', HOME_PAGE_TYPE_TEXT], ['languageFlags', LANGUAGE_FLAGS_TEXT]] as const) {
    if (items.some((item) => item.gate === 'ci-xml' && typeof item.check === 'string' && item.check.includes(check))) continue;
    const used = new Set(items.map((item) => item.id));
    let n = items.length + 1;
    while (used.has(`A-${stageNumber}-${String(n).padStart(2, '0')}`)) n++;
    const id = `A-${stageNumber}-${String(n).padStart(2, '0')}`;
    items.push({ id, text, gate: 'ci-xml', check, severity: 'minor' });
    added.push(`${id} ${check}`);
  }
  return added;
}
