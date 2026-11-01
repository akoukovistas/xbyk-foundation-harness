// The run-folder shim (plan section 4): a decomposed or assembled brief written out in the exact layout the POC's
// ingest scripts read from runs/<runId>/ (contract/BUILD-RESOURCES-CONTRACT.md section 1), so the ported scripts in
// compile/poc/ run on it unchanged:
//
//   site-profile.json                       written by write-site-profile.mjs from the files below, then given the
//                                           brief's second-channel candidates (the crawl evidence it would derive
//                                           them from is not part of a brief)
//   discovery/SITE-MAP.json                 synthesised from sitemap/routes.json and the scope's detected languages
//   discovery/COPY-INDEX.json               one entry per bound page copy (no block classification: that needs a crawl)
//   design/DESIGN-TOKENS.json               design/tokens.json without `_prov`
//   out/html_design/                        design/reference -> design/, design/assets -> assets/, source extras,
//                                           ASSET-MANIFEST.json (without `_prov`), CHROME-REFERENCE.json, and a
//                                           DESIGN-PAGE-MAP.json synthesised from the routes
//   out/build_resources/content_source/     each content page's body, under its original file name when the brief
//                                           records one (`_prov.ref` of a POC import)
//   out/locations.json                      content/locations.json
//   out/agent-resources/design-conventions/SKILL.md   design/conventions.md, when the brief supplies one (P3 skipped)
//   content-model/artifacts/CONTENT-MODEL.json        content-model/model.json
//   inputs/OWNER-NOTES.md                   scope/instructions.md (unless it is still the kfb init template)
//   inputs/SCOPE-DECISIONS.json             scope/scope.json in the POC's shape
//   discovery/FORMS.json                    features/kentico.forms/pack.json's inventory, else the forms detected on
//                                           the primary channel's design reference pages (src/forms/detect.ts)
//   inputs/FORMS-BRIEF.md                   features/kentico.forms/FORMS-BRIEF.md, the owner's forms decisions
//   second-channel/                         the owner-confirmed second property's pages, when the scope says
//                                           `detected` and the brief carries routes on a second channel
//
// Not in a brief, so absent from the shim (the prompts say "nothing was collected" for them): discovery/LITERALS.json,
// design/COMPONENT-INVENTORY.json, design/A11Y-BASELINE.json, the copy index's repeated-block classification.
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { INSTRUCTIONS_TEMPLATE } from '../brief/init.ts';
import { BRIEF_PATHS, briefPath, isDirectory, isFile, listFilesRecursive, readJson, writeJson, type ContentPage, type LoadedBrief } from '../brief/load.ts';
import type { BriefRoute, RouteVariant } from '../brief/types.ts';
import { buildInventory, detectPage, type DetectedPage, type FormsInventory } from '../forms/detect.ts';
import { briefFormsBriefPath, briefFormsInventory } from '../forms/feature.ts';
import { runPocScript, sortKeys } from './poc.ts';

export const SECOND_CHANNEL_DIR = 'second-channel';

export interface ShimResult {
  runDir: string;
  prefix: string;
  brand: string;
  primaryLanguage: string;
  /** Cultures beyond the primary one the owner confirmed (write-site-profile --languages). */
  languages: string[];
  primaryChannel: string;
  /** Brief routes on the primary channel, in brief order. */
  routes: BriefRoute[];
  /** Brief routes on the confirmed second channel (crawled-property pages). */
  secondRoutes: BriefRoute[];
  /** `${routeKey}\u0000${culture}` -> content_source-relative file name. */
  contentFiles: Map<string, string>;
  /** routeKey -> pageId in the synthesised SITE-MAP / DESIGN-PAGE-MAP. */
  pageIds: Map<string, string>;
  hasSourceUrl: boolean;
  hasTokens: boolean;
  hasAssetManifest: boolean;
  /** design/conventions.md was supplied, so P3 does not run. */
  conventionsSupplied: boolean;
  /** Where discovery/FORMS.json came from, and what it holds. */
  forms: { source: 'brief' | 'detected'; forms: number; external: number; briefed: boolean };
  warnings: string[];
}

/** Recursively drops every `_prov` key (the brief's provenance); everything else is the POC document as it was. */
export function withoutProv<T>(value: T): T {
  if (Array.isArray(value)) return value.map((entry) => withoutProv(entry)) as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) if (key !== '_prov') out[key] = withoutProv(entry);
    return out as T;
  }
  return value;
}

/** A brief variant's design reference (relative to design/reference/) as a path relative to html_design/. */
export function designFileOf(design: string): string {
  return design.startsWith('../source-extras/') ? design.slice('../source-extras/'.length) : `design/${design}`;
}

/** The content_source file name a POC import recorded in the page's `_prov.ref`, if any. */
function originalContentName(page: ContentPage | undefined): string | undefined {
  const ref = page?.frontMatter?._prov?.ref;
  if (typeof ref !== 'string') return undefined;
  const match = /(?:^|\/)content_source\/(.+\.md)$/.exec(ref);
  return match ? match[1] : undefined;
}

function familyOf(route: BriefRoute): string {
  if (route.archetype === 'home') return 'home';
  const segments = route.routeKey.split('/').filter(Boolean);
  return segments.length > 1 ? `${segments[0]}-${route.archetype}` : route.archetype;
}

function familyKind(archetype: string): string {
  if (archetype === 'listing' || archetype === 'container') return 'listing';
  if (['detail', 'article', 'person', 'event'].includes(archetype)) return 'detail';
  return 'single';
}

function languageCode(culture: string): string {
  return culture.split('-')[0];
}

async function writeText(file: string, text: string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, text, 'utf8');
}

/** Copies every file under `from` to `to`, skipping the relative paths `skip` accepts. */
async function copyTree(from: string, to: string, skip: (relative: string) => boolean = () => false): Promise<number> {
  let count = 0;
  for (const relative of await listFilesRecursive(from)) {
    if (skip(relative)) continue;
    const target = path.join(to, ...relative.split('/'));
    await mkdir(path.dirname(target), { recursive: true });
    await cp(path.join(from, ...relative.split('/')), target);
    count++;
  }
  return count;
}

/** Writes the shim for `brief` into `runDir` (emptied first). */
export async function writeShim(brief: LoadedBrief, runDir: string): Promise<ShimResult> {
  await rm(runDir, { recursive: true, force: true });
  for (const folder of ['inputs', 'discovery', 'design', 'content-model', 'spec', 'out', 'prompts', 'stages']) await mkdir(path.join(runDir, folder), { recursive: true });
  const warnings: string[] = [];
  const { manifest } = brief;
  const scope = brief.scope!;
  const prefix = manifest.project.prefix;
  const brand = manifest.project.brand;
  const sourceUrl = manifest.project.sourceUrl;
  const allRoutes = brief.routes?.routes ?? [];
  const primaryLanguage = manifest.project.primaryLanguage ?? scope.channels?.[0]?.primaryLanguage ?? 'en-US';
  const languages = scope.languages.decision === 'confirmed' ? scope.languages.requested.filter((c) => c !== primaryLanguage) : [];
  const primaryChannel = scope.channels?.find((c) => c.portRole === 'primary')?.codeName
    ?? scope.channels?.[0]?.codeName
    ?? allRoutes.find((r) => r.channel)?.channel
    ?? `${prefix}Web`;
  const routes = allRoutes.filter((r) => (r.channel ?? primaryChannel) === primaryChannel);
  const otherRoutes = allRoutes.filter((r) => (r.channel ?? primaryChannel) !== primaryChannel);
  const secondRoutes = scope.secondChannel.decision === 'detected' ? otherRoutes : [];
  if (otherRoutes.length > 0 && secondRoutes.length === 0) {
    warnings.push(`${otherRoutes.length} route(s) on channel(s) ${[...new Set(otherRoutes.map((r) => r.channel))].join(', ')} were left out: the second channel is '${scope.secondChannel.decision}', so stage 04's delta writer decides its pages`);
  }
  const pagesByKey = new Map(brief.pages.map((page) => [`${page.pageKey}\u0000${page.culture}`, page]));
  const pageForVariant = (variant: RouteVariant) => (variant.content ? pagesByKey.get(variant.content.replace(/\.md$/, '').split('/').join('\u0000')) : undefined);

  // ---- design ------------------------------------------------------------------------------------------------
  const html = path.join(runDir, 'out', 'html_design');
  await copyTree(briefPath(brief.dir, BRIEF_PATHS.reference), path.join(html, 'design'));
  await copyTree(briefPath(brief.dir, BRIEF_PATHS.assets), path.join(html, 'assets'));
  const extras = briefPath(brief.dir, 'design/source-extras');
  await copyTree(extras, html, (relative) => relative === 'DESIGN-PAGE-MAP.json' || relative.startsWith(`${SECOND_CHANNEL_DIR}/`));
  const hasAssetManifest = brief.assetManifest !== undefined;
  if (brief.assetManifest) await writeJson(path.join(html, 'ASSET-MANIFEST.json'), withoutProv(brief.assetManifest));
  else warnings.push('the brief has no design/ASSET-MANIFEST.json: the asset table fragment is empty and dropped assets cannot be detected');
  if (isFile(briefPath(brief.dir, BRIEF_PATHS.chrome))) await cp(briefPath(brief.dir, BRIEF_PATHS.chrome), path.join(html, 'CHROME-REFERENCE.json'));
  const hasTokens = brief.tokens !== undefined;
  // write-site-profile.mjs (POC, pinned) reads tokens.roles unguarded; CSS-derived tokens (sales-cli) have none.
  if (brief.tokens) await writeJson(path.join(runDir, 'design', 'DESIGN-TOKENS.json'), { roles: {}, ...(withoutProv(brief.tokens) as object) });

  // ---- copy ---------------------------------------------------------------------------------------------------
  const contentDir = path.join(runDir, 'out', 'build_resources', 'content_source');
  const contentFiles = new Map<string, string>();
  const usedNames = new Set<string>();
  const writtenPages = new Set<string>();
  const nameFor = (page: ContentPage | undefined, fallback: string): string => {
    let name = originalContentName(page);
    if (name?.startsWith(`${SECOND_CHANNEL_DIR}/`)) name = name.slice(SECOND_CHANNEL_DIR.length + 1);
    name ??= fallback;
    let unique = name;
    for (let n = 2; usedNames.has(unique); n++) unique = name.replace(/\.md$/, `-${n}.md`);
    usedNames.add(unique);
    return unique;
  };
  for (const route of routes) {
    for (const [culture, variant] of Object.entries(route.variants)) {
      const page = pageForVariant(variant);
      if (!variant.content) continue;
      if (!page) {
        warnings.push(`route ${route.routeKey} (${culture}) binds copy to content/pages/${variant.content}, which the brief does not have`);
        continue;
      }
      const name = nameFor(page, culture === primaryLanguage ? `${route.pageKey}.md` : `${culture}/${route.pageKey}.md`);
      await writeText(path.join(contentDir, ...name.split('/')), page.body);
      contentFiles.set(`${route.routeKey}\u0000${culture}`, name);
      writtenPages.add(page.relative);
    }
  }
  // Copy no route binds is still the customer's: it travels with the stage as the POC's content_source did.
  const secondPageKeys = new Set(secondRoutes.map((r) => r.pageKey));
  for (const page of brief.pages) {
    if (writtenPages.has(page.relative) || secondPageKeys.has(page.pageKey)) continue;
    if (originalContentName(page)?.startsWith(`${SECOND_CHANNEL_DIR}/`)) continue;
    const name = nameFor(page, page.culture === primaryLanguage ? `${page.pageKey}.md` : `${page.culture}/${page.pageKey}.md`);
    await writeText(path.join(contentDir, ...name.split('/')), page.body);
    writtenPages.add(page.relative);
  }
  await mkdir(contentDir, { recursive: true });
  if (isFile(briefPath(brief.dir, BRIEF_PATHS.locations))) await cp(briefPath(brief.dir, BRIEF_PATHS.locations), path.join(runDir, 'out', 'locations.json'));

  // ---- discovery: SITE-MAP, COPY-INDEX; design: DESIGN-PAGE-MAP ----------------------------------------------
  const target = sourceUrl ?? `https://${manifest.project.slug || 'site'}.invalid/`;
  const pageIds = new Map<string, string>();
  const sitePages: Record<string, unknown>[] = [];
  const mapPages: Record<string, unknown>[] = [];
  const copyPages: Record<string, unknown>[] = [];
  const families: Record<string, { kind: string; total: number; captured: number; exemplars: string[] }> = {};
  let counter = 0;
  for (const route of routes) {
    const primary = route.variants[primaryLanguage];
    if (route.container || !primary) continue;
    const pageId = `page-${String(++counter).padStart(3, '0')}`;
    pageIds.set(route.routeKey, pageId);
    const family = familyOf(route);
    const entry = families[family] ??= { kind: familyKind(route.archetype), total: 0, captured: 0, exemplars: [] };
    entry.total++;
    entry.captured++;
    if (entry.exemplars.length < 3) entry.exemplars.push(primary.path);
    const designFile = primary.design ? designFileOf(primary.design) : undefined;
    const localeFiles: Record<string, string> = {};
    const add = (culture: string, variant: RouteVariant, id: string) => {
      sitePages.push({
        pageId: id, url: variant.sourceUrl ?? new URL(variant.path, target).href, path: variant.path, locale: culture, family,
        titleHint: variant.title, routeKeyCandidate: route.routeKey, slugCandidate: variant.slug ?? route.routeKey.split('/').pop(),
        selected: true, depth: route.routeKey.split('/').length - (route.archetype === 'home' ? 1 : 0),
        inNav: typeof route.navOrder === 'number', navOrder: route.navOrder ?? null, priority: 0, alternates: {},
      });
      const contentSource = contentFiles.get(`${route.routeKey}\u0000${culture}`);
      if (contentSource) {
        const page = pageForVariant(variant);
        copyPages.push({
          pageId: id, locale: culture, family, archetypeHint: route.archetype, title: variant.title,
          contentSource: `content_source/${contentSource}`,
          ...(variant.design ? { designFile: designFileOf(variant.design) } : {}),
          counts: { characters: page?.body.length ?? 0, blocks: 0, pageContent: 0, chrome: 0, reusableCandidate: 0 },
        });
      }
    };
    add(primaryLanguage, primary, pageId);
    for (const [culture, variant] of Object.entries(route.variants)) {
      if (culture === primaryLanguage) continue;
      add(culture, variant, `${pageId}.${languageCode(culture)}`);
      if (variant.design) localeFiles[culture] = designFileOf(variant.design);
    }
    mapPages.push({
      pageId, path: primary.path, url: primary.sourceUrl, title: primary.title, designFile, family, locale: primaryLanguage,
      localeFiles, routeKeyCandidate: route.routeKey, slugCandidate: primary.slug, archetypeHint: route.archetype,
    });
  }
  const detected = [...new Set([primaryLanguage, ...(scope.languages.detected ?? [])])];
  const siteMap = {
    schemaVersion: 1,
    kind: 'site-map',
    sources: ['foundation-brief'],
    target: { url: target, origin: new URL(target).origin, allowedHosts: [] },
    bounds: { maxPages: sitePages.length, maxPerFamily: Math.max(1, ...Object.values(families).map((f) => f.total)), maxDepth: 0, include: [], exclude: [] },
    counts: { candidates: sitePages.length, selected: sitePages.length, excluded: 0 },
    families,
    pages: sitePages,
    excluded: [],
    locales: {
      default: primaryLanguage,
      strategy: detected.length > 1 ? 'path-prefix' : 'single',
      detected: detected.map((culture) => ({
        culture, code: languageCode(culture), confidence: 'high', evidence: ['foundation brief: scope/scope.json languages.detected'],
        pageCount: sitePages.filter((p) => p.locale === culture).length,
      })),
    },
    // The brief's routes are already the owner's tree: no menu regrouping (render-webpage-items applyMenuGrouping).
    navigation: null,
    warnings: [],
  };
  await writeJson(path.join(runDir, 'discovery', 'SITE-MAP.json'), siteMap);
  await writeJson(path.join(runDir, 'discovery', 'COPY-INDEX.json'), {
    schemaVersion: 1, kind: 'copy-index', pages: copyPages, blocks: [], nearDuplicates: [],
    counts: { pages: copyPages.length, blocks: 0, chrome: 0, chromeCandidate: 0, pageContent: 0, reusableCandidate: 0 }, warnings: [],
  });
  const originalMap = isFile(path.join(extras, 'DESIGN-PAGE-MAP.json')) ? await readJson<Record<string, unknown>>(path.join(extras, 'DESIGN-PAGE-MAP.json')) : {};
  await writeJson(path.join(html, 'DESIGN-PAGE-MAP.json'), {
    ...originalMap,
    schemaVersion: 1,
    kind: 'design-page-map',
    primaryLocale: primaryLanguage,
    locales: detected,
    pages: mapPages,
  });

  // ---- content model, owner notes, scope ---------------------------------------------------------------------
  if (isFile(briefPath(brief.dir, BRIEF_PATHS.model))) {
    await mkdir(path.join(runDir, 'content-model', 'artifacts'), { recursive: true });
    await cp(briefPath(brief.dir, BRIEF_PATHS.model), path.join(runDir, 'content-model', 'artifacts', 'CONTENT-MODEL.json'));
  } else {
    warnings.push('the brief has no content-model/model.json: the spec writer works without an agreed content model');
  }
  const instructions = isFile(briefPath(brief.dir, BRIEF_PATHS.instructions)) ? await readFile(briefPath(brief.dir, BRIEF_PATHS.instructions), 'utf8') : '';
  if (instructions.trim() !== '' && instructions.replace(/\r\n/g, '\n').trim() !== INSTRUCTIONS_TEMPLATE.trim()) {
    await writeText(path.join(runDir, 'inputs', 'OWNER-NOTES.md'), instructions);
  }
  const second = scope.secondChannel;
  const decisions = {
    schemaVersion: 1,
    ...(scope.decidedAt ? { decidedAt: scope.decidedAt } : {}),
    secondChannel: {
      decision: second.decision,
      ...(second.url ? { url: second.url } : {}),
      ...(second.brief ? { brief: second.brief } : {}),
      ...(second.decidedBy ? { decidedBy: second.decidedBy } : {}),
      candidates: second.candidates ?? [],
    },
    languages: {
      decision: scope.languages.decision,
      requested: scope.languages.requested,
      ...(scope.languages.decidedBy ? { decidedBy: scope.languages.decidedBy } : {}),
      detected: scope.languages.detected ?? [],
      unrequested: scope.languages.unrequested ?? [],
    },
  };
  await writeJson(path.join(runDir, 'inputs', 'SCOPE-DECISIONS.json'), decisions);

  const conventions = briefPath(brief.dir, 'design/conventions.md');
  const conventionsSupplied = isFile(conventions);
  if (conventionsSupplied) {
    await mkdir(path.join(runDir, 'out', 'agent-resources', 'design-conventions'), { recursive: true });
    await cp(conventions, path.join(runDir, 'out', 'agent-resources', 'design-conventions', 'SKILL.md'));
  }

  // ---- forms -------------------------------------------------------------------------------------------------
  // The brief's inventory when it has one (an import of a POC run that detected them); otherwise the forms on the
  // primary channel's pages, read from their design reference the way the POC read its captured markup.
  let inventory = briefFormsInventory(brief);
  const formsSource: ShimResult['forms']['source'] = inventory ? 'brief' : 'detected';
  if (!inventory) {
    const pages: DetectedPage[] = [];
    const routeKeyByUrl = new Map<string, string>();
    for (const route of routes) {
      const variant = route.variants[primaryLanguage];
      if (route.container || !variant?.design) continue;
      const file = path.join(briefPath(brief.dir, BRIEF_PATHS.reference), ...variant.design.split('/'));
      if (!isFile(file)) continue;
      const url = variant.sourceUrl ?? new URL(variant.path, target).href;
      routeKeyByUrl.set(url, route.routeKey);
      pages.push(detectPage(await readFile(file, 'utf8'), url));
    }
    inventory = buildInventory(pages, { prefix, routeKeyByUrl, pageCount: pages.length });
  }
  await writeJson(path.join(runDir, 'discovery', 'FORMS.json'), sortKeys(inventory) as FormsInventory);
  const formsBrief = briefFormsBriefPath(brief.dir);
  if (formsBrief) await cp(formsBrief, path.join(runDir, 'inputs', 'FORMS-BRIEF.md'));

  // ---- second channel ----------------------------------------------------------------------------------------
  if (secondRoutes.length > 0) {
    await writeSecondChannel(brief, runDir, secondRoutes, primaryLanguage, pageForVariant, warnings);
  }

  // ---- site profile: the POC's own script over the files above -----------------------------------------------
  const profileArgs = ['--run', runDir, '--brand', brand, '--prefix', prefix, '--primary-language', primaryLanguage];
  if (languages.length > 0) profileArgs.push('--languages', languages.join(','));
  await runPocScript('write-site-profile.mjs', profileArgs, { logDir: path.join(runDir, 'logs') });
  const profilePath = path.join(runDir, 'site-profile.json');
  const profile = await readJson<Record<string, unknown>>(profilePath);
  profile.secondChannelCandidates = second.candidates ?? [];
  if (!sourceUrl) {
    delete profile.sourceUrl;
    delete profile.domainHint;
  }
  await writeJson(profilePath, profile);

  return {
    runDir, prefix, brand, primaryLanguage, languages, primaryChannel, routes, secondRoutes, contentFiles, pageIds,
    hasSourceUrl: Boolean(sourceUrl), hasTokens, hasAssetManifest, conventionsSupplied,
    forms: { source: formsSource, forms: inventory.forms.length, external: inventory.external.length, briefed: Boolean(formsBrief) },
    warnings,
  };
}

/**
 * The owner-confirmed second property, laid out as the POC's nested crawl (runs/<id>/second-channel/): its own design
 * mirror, its copy and its route skeleton. A POC import keeps its mirror under design/source-extras/second-channel/.
 */
async function writeSecondChannel(
  brief: LoadedBrief, runDir: string, routes: BriefRoute[], primaryLanguage: string,
  pageForVariant: (variant: RouteVariant) => ContentPage | undefined, warnings: string[],
): Promise<void> {
  const nested = path.join(runDir, SECOND_CHANNEL_DIR);
  const html = path.join(nested, 'out', 'html_design');
  const extras = briefPath(brief.dir, `design/source-extras/${SECOND_CHANNEL_DIR}`);
  if (isDirectory(extras)) await copyTree(extras, html);
  const contentDir = path.join(nested, 'out', 'build_resources', 'content_source');
  await mkdir(contentDir, { recursive: true });
  const skeleton = [];
  for (const route of routes) {
    const variants: Record<string, Record<string, unknown>> = {};
    for (const [culture, variant] of Object.entries(route.variants)) {
      let designFile = variant.design ? designFileOf(variant.design) : undefined;
      if (designFile?.startsWith(`${SECOND_CHANNEL_DIR}/`)) designFile = designFile.slice(SECOND_CHANNEL_DIR.length + 1);
      else if (designFile && variant.design) {
        const from = path.join(briefPath(brief.dir, BRIEF_PATHS.reference), ...variant.design.split('/'));
        if (isFile(from)) {
          await mkdir(path.dirname(path.join(html, ...designFile.split('/'))), { recursive: true });
          await cp(from, path.join(html, ...designFile.split('/')));
        }
      }
      let contentSource: string | undefined;
      const page = pageForVariant(variant);
      if (page) {
        const ref = page.frontMatter?._prov?.ref;
        const original = typeof ref === 'string' ? /content_source\/(?:second-channel\/)?(.+\.md)$/.exec(ref)?.[1] : undefined;
        contentSource = original ?? (culture === primaryLanguage ? `${route.pageKey}.md` : `${culture}/${route.pageKey}.md`);
        await writeText(path.join(contentDir, ...contentSource.split('/')), page.body);
      } else if (variant.content) {
        warnings.push(`second-channel route ${route.routeKey} (${culture}) binds copy the brief does not have`);
      }
      variants[culture] = {
        path: variant.path, title: variant.title,
        ...(variant.slug !== undefined ? { slug: variant.slug } : {}),
        ...(designFile ? { designFile } : {}),
        ...(variant.sourceUrl ? { sourceUrl: variant.sourceUrl } : {}),
        ...(contentSource ? { contentSource } : {}),
      };
    }
    skeleton.push({
      routeKey: route.routeKey, archetype: route.archetype, channel: route.channel, pageType: route.pageType, template: route.template,
      parentRouteKey: route.parentRouteKey, navOrder: route.navOrder ?? null, inSitemap: route.inSitemap, container: route.container, variants,
    });
  }
  await writeJson(path.join(nested, 'spec', 'fragments', 'routes.json'), {
    schemaVersion: 1, kind: 'route-skeleton', note: 'The confirmed second property, from the foundation brief.',
    channel: { codeName: routes[0]?.channel, displayName: routes[0]?.channel, primaryLanguage, languages: [primaryLanguage] },
    routes: skeleton,
  });
  // assemble-stage only copies the nested mirror when its DESIGN-PAGE-MAP.json exists (Invoke-Ingest.ps1 checks it).
  if (!isFile(path.join(html, 'DESIGN-PAGE-MAP.json'))) await writeJson(path.join(html, 'DESIGN-PAGE-MAP.json'), { schemaVersion: 1, kind: 'design-page-map', pages: [] });
}
