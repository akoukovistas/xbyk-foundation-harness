// kfb prepare --source poc-run:<runDir>: imports a POC ingest run (runs/<runId>/ of Kentico/xbyk-foundation-poc,
// layout in contract/BUILD-RESOURCES-CONTRACT.md section 1) into a brief.
//
//   passthrough (default)  the run's stages/*/ are copied unchanged into compiled/stages and the brief records
//                          `precompiled`: kfb compile only re-checks them, so the build reads exactly what the POC
//                          would have read (the like-for-like path).
//   decompose              the run is taken apart into brief sections - routes, verbatim page copy, the design
//                          mirror, tokens, chrome, archetypes, the content model - each entry with `_prov`. Compiling
//                          such a brief back into stage specs is M6 part 2.
//
// Both modes carry the owner's scope decisions (inputs/SCOPE-DECISIONS.json) and custom instructions
// (inputs/OWNER-NOTES.md); decompose also carries the forms the run detected (discovery/FORMS.json) and the owner's
// forms brief (inputs/FORMS-BRIEF.md) into features/kentico.forms/. The run folder is only read.
import { cp, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { StageSpec, StageSpecRoute } from '../../spec/validate.ts';
import { FORMS_BRIEF_FILE, FORMS_FEATURE_DIR, FORMS_FEATURE_ID } from '../../forms/feature.ts';
import { formatFrontMatter } from '../frontmatter.ts';
import { INSTRUCTIONS_TEMPLATE, emptyScope, initBrief } from '../init.ts';
import {
  BRIEF_PATHS, BriefError, briefPath, hashFile, isDirectory, isFile, listFilesRecursive, loadBrief, pageKeyOf, readJson, writeJson,
} from '../load.ts';
import type {
  Archetype, ArchetypesFile, BriefManifest, BriefRoute, NavigationFile, NavigationItem, Prov, RoutesFile, Scope, SourcesFile,
} from '../types.ts';

export type PrepareMode = 'passthrough' | 'decompose';

export interface PocRunResult {
  mode: PrepareMode;
  sourceId: string;
  stages: { stageId: string; enabled: boolean }[];
  counts: Record<string, number>;
  warnings: string[];
}

const SOURCE_ID = 'poc-run';
const CULTURE = /^[a-z]{2,3}(-[A-Z][a-z]{3})?(-[A-Z]{2})?$/;

interface RunStage {
  stageId: string;
  dir: string;
  spec: StageSpec;
}

async function packageVersion(): Promise<string> {
  const raw = await readFile(new URL('../../../package.json', import.meta.url), 'utf8');
  return (JSON.parse(raw) as { version: string }).version;
}

function prov(ref: string, extra: Partial<Prov> = {}): Prov {
  return { source: SOURCE_ID, ref, method: 'deterministic', confidence: 'high', ...extra };
}

async function readRunStages(runDir: string): Promise<RunStage[]> {
  const stagesDir = path.join(runDir, 'stages');
  if (!isDirectory(stagesDir)) throw new BriefError(`${runDir} is not a POC ingest run: it has no stages/ folder`);
  const stages: RunStage[] = [];
  for (const entry of (await readdir(stagesDir, { withFileTypes: true })).filter((e) => e.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) {
    const specFile = path.join(stagesDir, entry.name, 'stage-spec.json');
    if (!isFile(specFile)) continue;
    let spec: StageSpec;
    try {
      spec = await readJson<StageSpec>(specFile);
    } catch (error) {
      throw new BriefError(`${specFile} is not readable JSON: ${(error as Error).message}`);
    }
    stages.push({ stageId: entry.name, dir: path.join(stagesDir, entry.name), spec });
  }
  if (stages.length === 0) throw new BriefError(`${stagesDir} holds no stage folder with a stage-spec.json`);
  return stages;
}

const LANGUAGE_DECISIONS = new Set(['confirmed', 'declined', 'none-detected', 'unconfirmed']);
const CHANNEL_DECISIONS = new Set(['detected', 'brief', 'regional', 'none', 'unconfirmed']);

/** scope.json from the run's SCOPE-DECISIONS.json (same values) and its stage specs. */
async function scopeFromRun(runDir: string, stages: RunStage[], warnings: string[]): Promise<Scope> {
  const scope = emptyScope();
  const file = path.join(runDir, 'inputs', 'SCOPE-DECISIONS.json');
  if (isFile(file)) {
    const decisions = await readJson<Record<string, any>>(file);
    if (typeof decisions.decidedAt === 'string') scope.decidedAt = decisions.decidedAt;
    const languages = decisions.languages ?? {};
    scope.languages = {
      decision: LANGUAGE_DECISIONS.has(languages.decision) ? languages.decision : 'unconfirmed',
      requested: arrayOfStrings(languages.requested),
      detected: arrayOfStrings(languages.detected),
      unrequested: arrayOfStrings(languages.unrequested),
      ...(typeof languages.decidedBy === 'string' ? { decidedBy: languages.decidedBy } : {}),
    };
    const second = decisions.secondChannel ?? {};
    scope.secondChannel = {
      decision: CHANNEL_DECISIONS.has(second.decision) ? second.decision : 'unconfirmed',
      candidates: arrayOfStrings(second.candidates),
      ...(typeof second.url === 'string' ? { url: second.url } : {}),
      ...(typeof second.brief === 'string' ? { brief: second.brief } : {}),
      ...(typeof second.decidedBy === 'string' ? { decidedBy: second.decidedBy } : {}),
    };
  } else {
    // A run made before decisions were recorded: nobody decided, so the owner has to (R-08).
    warnings.push('the run has no inputs/SCOPE-DECISIONS.json; languages and second channel are left unconfirmed');
    scope.languages = { decision: 'unconfirmed', requested: [], detected: [], unrequested: [] };
    scope.secondChannel = { decision: 'unconfirmed', candidates: [] };
  }
  const channels = new Map<string, NonNullable<Scope['channels']>[number]>();
  for (const { spec } of stages) {
    for (const channel of spec.channels ?? []) {
      if (!channels.has(channel.codeName)) {
        channels.set(channel.codeName, {
          codeName: channel.codeName, displayName: channel.displayName, portRole: channel.portRole,
          primaryLanguage: channel.primaryLanguage, languages: channel.languages,
        });
      }
    }
  }
  scope.channels = [...channels.values()];
  scope.stages = stages.map(({ stageId, spec }) => ({
    stageId, enabled: spec.enabled !== false, ...(spec.disabledReason ? { disabledReason: spec.disabledReason } : {}),
  }));
  return scope;
}

function arrayOfStrings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

/** Creates the brief from the first stage spec, or reuses a brief kfb init made that has no source yet. */
async function openTargetBrief(dir: string, first: StageSpec, warnings: string[]): Promise<{ manifest: BriefManifest; conflicts: string[] }> {
  const root = path.resolve(dir);
  const conflicts: string[] = [];
  if (!isFile(briefPath(root, BRIEF_PATHS.manifest))) {
    const manifest = await initBrief(root, {
      brand: first.brand, prefix: first.prefix, sourceUrl: first.sourceUrl, primaryLanguage: first.primaryLanguage,
    });
    return { manifest, conflicts };
  }
  const { manifest } = await loadBrief(root);
  if ((manifest.sources ?? []).length > 0) {
    throw new BriefError(`${root} already has sources (${manifest.sources.map((s) => s.id).join(', ')}); prepare into a new folder`);
  }
  if (manifest.project.prefix !== first.prefix) conflicts.push(`project prefix: the brief says '${manifest.project.prefix}', the run's specs say '${first.prefix}'`);
  if (manifest.project.brand !== first.brand) conflicts.push(`project brand: the brief says '${manifest.project.brand}', the run's specs say '${first.brand}'`);
  if (!manifest.project.sourceUrl && first.sourceUrl) manifest.project.sourceUrl = first.sourceUrl;
  if (conflicts.length > 0) warnings.push(...conflicts.map((c) => `conflict recorded in ${BRIEF_PATHS.conflicts}: ${c}`));
  return { manifest, conflicts };
}

/**
 * A POC run is imported first and alone: passthrough makes the brief precompiled, decompose fills every section the
 * way the run had it. Other sources merge into a decomposed brief afterwards (adapters/merge.ts).
 */
export async function prepareFromPocRun(dir: string, location: string, requestedMode?: string): Promise<PocRunResult> {
  const mode = (requestedMode ?? 'passthrough') as PrepareMode;
  if (mode !== 'passthrough' && mode !== 'decompose') throw new BriefError(`--mode must be passthrough or decompose (got '${mode}')`);
  const runDir = path.resolve(location);
  if (!isDirectory(runDir)) throw new BriefError(`POC run folder not found: ${runDir}`);
  const stages = await readRunStages(runDir);
  const warnings: string[] = [];
  const root = path.resolve(dir);
  const { manifest, conflicts } = await openTargetBrief(root, stages[0].spec, warnings);
  const counts: Record<string, number> = {};

  // ------------------------------------------------------------------------------------- scope + instructions ---
  await writeJson(briefPath(root, BRIEF_PATHS.scope), await scopeFromRun(runDir, stages, warnings));
  const notes = path.join(runDir, 'inputs', 'OWNER-NOTES.md');
  if (isFile(notes)) await cp(notes, briefPath(root, BRIEF_PATHS.instructions));
  else if (!isFile(briefPath(root, BRIEF_PATHS.instructions))) await writeFile(briefPath(root, BRIEF_PATHS.instructions), INSTRUCTIONS_TEMPLATE, 'utf8');
  manifest.sections.scope = { status: 'present', _prov: prov('inputs/SCOPE-DECISIONS.json') };
  manifest.sections.instructions = isFile(notes) ? { status: 'present', _prov: prov('inputs/OWNER-NOTES.md') } : { status: 'present' };

  if (conflicts.length > 0) {
    await writeJson(briefPath(root, BRIEF_PATHS.conflicts), {
      schemaVersion: 1,
      conflicts: conflicts.map((topic, index) => ({ id: `C-${String(index + 1).padStart(2, '0')}`, topic, where: 'brief.json project vs the run\'s stage specs', resolved: false })),
    });
  }

  if (mode === 'passthrough') {
    await mkdir(briefPath(root, BRIEF_PATHS.compiledStages), { recursive: true });
    for (const stage of stages) await cp(stage.dir, path.join(briefPath(root, BRIEF_PATHS.compiledStages), stage.stageId), { recursive: true });
    // run.ts looks for agent-resources/design-conventions/SKILL.md beside the stages folder it is given.
    const agentResources = path.join(runDir, 'agent-resources');
    if (isDirectory(agentResources)) await cp(agentResources, briefPath(root, `${BRIEF_PATHS.compiled}/agent-resources`), { recursive: true });
    manifest.precompiled = {
      source: SOURCE_ID,
      stages: await Promise.all(stages.map(async (s) => ({ stageId: s.stageId, sha256: await hashFile(path.join(s.dir, 'stage-spec.json')), enabled: s.spec.enabled !== false }))),
    };
    manifest.sections.compiled = { status: 'precompiled', _prov: prov('stages/') };
    counts.stages = stages.length;
  } else {
    Object.assign(counts, await decompose(root, runDir, stages, manifest, warnings));
    const forms = await importForms(root, runDir, manifest);
    if (forms !== null) counts.forms = forms;
  }

  // --------------------------------------------------------------------------------------------------- sources ---
  const files: Record<string, string> = {};
  for (const relative of ['inputs/SCOPE-DECISIONS.json', 'inputs/OWNER-NOTES.md', 'inputs/FORMS-BRIEF.md', 'discovery/FORMS.json', 'content-model/artifacts/CONTENT-MODEL.json', 'site-profile.json', 'run.json']) {
    if (isFile(path.join(runDir, ...relative.split('/')))) files[relative] = await hashFile(path.join(runDir, ...relative.split('/')));
  }
  for (const stage of stages) files[`stages/${stage.stageId}/stage-spec.json`] = await hashFile(path.join(stage.dir, 'stage-spec.json'));
  const sourcesFile: SourcesFile = isFile(briefPath(root, BRIEF_PATHS.sources))
    ? await readJson<SourcesFile>(briefPath(root, BRIEF_PATHS.sources))
    : { schemaVersion: 1, sources: [] };
  sourcesFile.sources.push({
    id: SOURCE_ID, kind: 'poc-run', ref: runDir, mode, adapter: 'poc-run', adapterVersion: await packageVersion(),
    importedAt: new Date().toISOString(), copied: false, files,
  });
  await writeJson(briefPath(root, BRIEF_PATHS.sources), sourcesFile);
  manifest.sources.push({ id: SOURCE_ID, kind: 'poc-run', mode });
  delete manifest.readiness;
  await writeJson(briefPath(root, BRIEF_PATHS.manifest), manifest);

  return { mode, sourceId: SOURCE_ID, stages: stages.map((s) => ({ stageId: s.stageId, enabled: s.spec.enabled !== false })), counts, warnings };
}

// ------------------------------------------------------------------------------------------------------- forms ---

/**
 * The run's forms inventory (POC ingest after e30db6e) and the owner's forms brief, as the brief's forms section.
 * Returns the number of forms, or null for a run older than the forms phase (compile then detects them).
 */
async function importForms(root: string, runDir: string, manifest: BriefManifest): Promise<number | null> {
  const inventoryFile = path.join(runDir, 'discovery', 'FORMS.json');
  const ownerBrief = path.join(runDir, 'inputs', 'FORMS-BRIEF.md');
  if (!isFile(inventoryFile) && !isFile(ownerBrief)) return null;
  const dir = briefPath(root, FORMS_FEATURE_DIR);
  await mkdir(dir, { recursive: true });
  let forms = 0;
  if (isFile(inventoryFile)) {
    const inventory = await readJson<{ forms?: unknown[] }>(inventoryFile);
    forms = Array.isArray(inventory.forms) ? inventory.forms.length : 0;
    await writeJson(path.join(dir, 'pack.json'), { schemaVersion: 1, id: FORMS_FEATURE_ID, data: { inventory }, _prov: prov('discovery/FORMS.json') });
    if (!manifest.features.some((feature) => feature.id === FORMS_FEATURE_ID)) manifest.features.push({ id: FORMS_FEATURE_ID });
  }
  if (isFile(ownerBrief)) await cp(ownerBrief, path.join(dir, FORMS_BRIEF_FILE));
  return forms;
}

// ---------------------------------------------------------------------------------------------------- decompose ---

/** A route variant's designFile (relative to html_design/) as a path relative to design/reference/. */
function referencePathOf(designFile: string): string {
  return designFile.startsWith('design/') ? designFile.slice('design/'.length) : `../source-extras/${designFile}`;
}

/** Adds `_prov` to every object entry of every top-level array (palette, fontFamilies, ...) and to the file. */
function withTokenProv(tokens: Record<string, unknown>, ref: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(tokens)) {
    out[key] = Array.isArray(value)
      ? value.map((entry, index) => (entry && typeof entry === 'object' && !Array.isArray(entry) ? { ...entry, _prov: prov(`${ref}#/${key}/${index}`) } : entry))
      : value;
  }
  out._prov = prov(ref);
  return out;
}

async function decompose(root: string, runDir: string, stages: RunStage[], manifest: BriefManifest, warnings: string[]): Promise<Record<string, number>> {
  const enabled = stages.filter((s) => s.spec.enabled !== false);
  const used = enabled.length > 0 ? enabled : [stages[0]];
  const base = used[0];
  const resources = (stage: RunStage) => path.join(stage.dir, 'build_resources');
  const rel = (stage: RunStage, ...parts: string[]) => ['stages', stage.stageId, 'build_resources', ...parts].join('/');
  const counts: Record<string, number> = {};

  // ---- design: html_design/design -> design/reference, assets -> design/assets, everything else -> source-extras
  const designRoot = briefPath(root, 'design');
  for (const stage of used) {
    const html = path.join(resources(stage), 'html_design');
    if (!isDirectory(html)) continue;
    for (const relative of await listFilesRecursive(html)) {
      const [head] = relative.split('/');
      let target: string;
      if (head === 'design') target = path.join(designRoot, 'reference', ...relative.split('/').slice(1));
      else if (head === 'assets') target = path.join(designRoot, 'assets', ...relative.split('/').slice(1));
      else if (['DESIGN-TOKENS.json', 'CHROME-REFERENCE.json', 'ASSET-MANIFEST.json'].includes(relative)) continue;
      else target = path.join(designRoot, 'source-extras', ...relative.split('/'));
      if (isFile(target)) continue; // the first enabled stage wins; later stages carry the same mirror
      await mkdir(path.dirname(target), { recursive: true });
      await cp(path.join(html, ...relative.split('/')), target);
    }
  }
  counts.referenceFiles = (await listFilesRecursive(path.join(designRoot, 'reference'))).length;
  counts.assetFiles = (await listFilesRecursive(path.join(designRoot, 'assets'))).length;

  const baseHtml = path.join(resources(base), 'html_design');
  const tokensFile = [path.join(baseHtml, 'DESIGN-TOKENS.json'), path.join(runDir, 'design', 'DESIGN-TOKENS.json')].find(isFile);
  if (tokensFile) {
    const ref = path.relative(runDir, tokensFile).split(path.sep).join('/');
    await writeJson(briefPath(root, BRIEF_PATHS.tokens), withTokenProv(await readJson<Record<string, unknown>>(tokensFile), ref));
  } else {
    warnings.push('the run has no DESIGN-TOKENS.json; design/tokens.json is missing (R-05 will block)');
  }
  if (isFile(path.join(baseHtml, 'CHROME-REFERENCE.json'))) await cp(path.join(baseHtml, 'CHROME-REFERENCE.json'), briefPath(root, BRIEF_PATHS.chrome));
  if (isFile(path.join(baseHtml, 'ASSET-MANIFEST.json'))) {
    const manifestRef = rel(base, 'html_design', 'ASSET-MANIFEST.json');
    const assets = await readJson<Record<string, unknown> & { assets?: Record<string, unknown>[] }>(path.join(baseHtml, 'ASSET-MANIFEST.json'));
    await writeJson(briefPath(root, BRIEF_PATHS.assetManifest), {
      ...assets,
      assets: (assets.assets ?? []).map((asset, index) => ({ ...asset, _prov: prov(`${manifestRef}#/assets/${index}`) })),
      _prov: prov(manifestRef),
    });
  }
  const conventions = path.join(runDir, 'agent-resources', 'design-conventions', 'SKILL.md');
  if (isFile(conventions)) await cp(conventions, briefPath(root, 'design/conventions.md'));

  // ---- routes: every enabled stage's routes, merged per (channel, routeKey); later stages add variants
  const merged = new Map<string, { route: StageSpecRoute; stage: RunStage; index: number; variants: Map<string, { variant: StageSpecRoute['variants'][string]; stage: RunStage }> }>();
  for (const stage of used) {
    (stage.spec.routes ?? []).forEach((route, index) => {
      const key = `${route.channel}\u0000${route.routeKey}`;
      let entry = merged.get(key);
      if (!entry) {
        entry = { route, stage, index, variants: new Map() };
        merged.set(key, entry);
      }
      for (const [culture, variant] of Object.entries(route.variants ?? {})) {
        if (!entry.variants.has(culture)) entry.variants.set(culture, { variant, stage });
      }
    });
  }

  const pagesRoot = briefPath(root, BRIEF_PATHS.pages);
  const boundSources = new Set<string>();
  const routes: BriefRoute[] = [];
  const usedPageKeys = new Map<string, string>();
  for (const { route, stage, index, variants } of merged.values()) {
    // A page served by two channels shares its routeKey; its copy may differ, so the second gets its own folder.
    let pageKey = pageKeyOf(route.routeKey);
    const owner = usedPageKeys.get(pageKey);
    if (owner !== undefined && owner !== route.channel) pageKey = `${pageKey}--${route.channel.toLowerCase()}`;
    usedPageKeys.set(pageKey, route.channel);

    const briefVariants: BriefRoute['variants'] = {};
    for (const [culture, { variant, stage: variantStage }] of variants) {
      const out: BriefRoute['variants'][string] = { path: variant.path, title: variant.title };
      if (variant.slug !== undefined) out.slug = variant.slug;
      if (variant.sourceUrl !== undefined) out.sourceUrl = variant.sourceUrl;
      if (variant.mode !== undefined) out.mode = variant.mode;
      if (variant.designFile) out.design = referencePathOf(variant.designFile);
      if (variant.contentSource) {
        const dirName = variantStage.spec.contentSource?.dir ?? 'content_source';
        const source = path.join(resources(variantStage), dirName, ...variant.contentSource.split('/'));
        if (isFile(source)) {
          const ref = rel(variantStage, dirName, variant.contentSource);
          const header = formatFrontMatter({
            pageKey, culture, routeKey: route.routeKey, title: variant.title, sourceUrl: variant.sourceUrl, _prov: prov(ref),
          });
          const target = path.join(pagesRoot, pageKey, `${culture}.md`);
          await mkdir(path.dirname(target), { recursive: true });
          await writeFile(target, header + (await readFile(source, 'utf8')), 'utf8');
          out.content = `${pageKey}/${culture}.md`;
          boundSources.add(`${dirName}/${variant.contentSource}`);
        } else {
          warnings.push(`route ${route.routeKey} (${culture}) binds copy to ${variant.contentSource}, which the run does not have`);
        }
      }
      briefVariants[culture] = out;
    }
    routes.push({
      routeKey: route.routeKey,
      pageKey,
      archetype: route.archetype,
      channel: route.channel,
      pageType: route.pageType,
      ...(route.template ? { template: route.template } : {}),
      parentRouteKey: route.parentRouteKey ?? null,
      navOrder: route.navOrder ?? null,
      inSitemap: route.inSitemap,
      container: route.container,
      variants: briefVariants,
      _prov: prov(`stages/${stage.stageId}/stage-spec.json#/routes/${index}`),
    });
  }
  const routesFile: RoutesFile = { schemaVersion: 1, routes };
  await writeJson(briefPath(root, BRIEF_PATHS.routes), routesFile);
  counts.routes = routes.length;

  // Copy no route binds (still verbatim): kept under its file name so nothing the crawl captured is lost.
  const primary = base.spec.primaryLanguage;
  for (const stage of used) {
    const dirName = stage.spec.contentSource?.dir ?? 'content_source';
    for (const relative of await listFilesRecursive(path.join(resources(stage), dirName))) {
      if (!relative.endsWith('.md') || boundSources.has(`${dirName}/${relative}`)) continue;
      const parts = relative.split('/');
      const culture = parts.length > 1 && CULTURE.test(parts[0]) ? parts[0] : primary;
      const pageKey = pageKeyOf(parts[parts.length - 1].replace(/\.md$/, '').toLowerCase().replace(/[^a-z0-9_-]+/g, '-'));
      const target = path.join(pagesRoot, pageKey, `${culture}.md`);
      if (isFile(target)) continue;
      await mkdir(path.dirname(target), { recursive: true });
      const source = await readFile(path.join(resources(stage), dirName, ...parts), 'utf8');
      await writeFile(target, formatFrontMatter({ pageKey, culture, _prov: prov(rel(stage, dirName, relative)) }) + source, 'utf8');
      boundSources.add(`${dirName}/${relative}`);
    }
  }
  counts.contentPages = (await listFilesRecursive(pagesRoot)).length;

  // ---- navigation: routes with a navOrder, nested by parentRouteKey (the home route's children are top level)
  const navigation: NavigationFile = { schemaVersion: 1, menus: [] };
  for (const channel of [...new Set(routes.map((r) => r.channel ?? ''))]) {
    const inMenu = routes.filter((r) => (r.channel ?? '') === channel && typeof r.navOrder === 'number' && !r.container);
    const home = routes.find((r) => (r.channel ?? '') === channel && Object.values(r.variants).some((v) => v.path === '/'));
    const label = (r: BriefRoute) => (r.variants[primary] ?? Object.values(r.variants)[0])?.title;
    // Top level: no parent, the home page as parent, or a parent that is not in the menu itself.
    const isTopLevel = (r: BriefRoute) =>
      r.parentRouteKey === null || r.parentRouteKey === home?.routeKey || !inMenu.some((p) => p.routeKey === r.parentRouteKey);
    const toItems = (list: BriefRoute[], trail: string[]): NavigationItem[] => list
      .filter((r) => !trail.includes(r.routeKey))
      .sort((a, b) => (a.navOrder as number) - (b.navOrder as number))
      .map((r) => {
        const children = r.routeKey === home?.routeKey ? [] : toItems(inMenu.filter((c) => c.parentRouteKey === r.routeKey), [...trail, r.routeKey]);
        return { label: label(r), routeKey: r.routeKey, ...(children.length > 0 ? { children } : {}) };
      });
    navigation.menus.push({ id: 'main', ...(channel ? { channel } : {}), items: toItems(inMenu.filter(isTopLevel), []), _prov: prov('stages/*/stage-spec.json#/routes (navOrder, parentRouteKey)') });
  }
  await writeJson(briefPath(root, BRIEF_PATHS.navigation), navigation);

  // ---- archetypes: the designFiles representative, else the first route of that archetype with a design file
  const archetypes: Archetype[] = [];
  const ids = [...new Set([...routes.filter((r) => !r.container).map((r) => r.archetype), ...used.flatMap((s) => (s.spec.designFiles ?? []).map((d) => d.archetype))])];
  for (const id of ids) {
    const routeKeys = routes.filter((r) => r.archetype === id).map((r) => r.routeKey);
    let reference: string | undefined;
    let locale: string | undefined;
    let ref: string | undefined;
    for (const stage of used) {
      const index = (stage.spec.designFiles ?? []).findIndex((d) => d.archetype === id);
      if (index >= 0) {
        const entry = stage.spec.designFiles[index];
        reference = referencePathOf(entry.file);
        locale = entry.locale;
        ref = `stages/${stage.stageId}/stage-spec.json#/designFiles/${index}`;
        break;
      }
    }
    if (!reference) {
      const route = routes.find((r) => r.archetype === id && Object.values(r.variants).some((v) => v.design));
      const variant = route && Object.entries(route.variants).find(([, v]) => v.design);
      if (route && variant) {
        reference = variant[1].design;
        locale = variant[0];
        ref = route._prov.ref;
      }
    }
    const exists = reference !== undefined && isFile(path.join(designRoot, 'reference', ...reference.split('/')));
    archetypes.push({
      id,
      status: exists ? 'captured' : 'missing',
      ...(reference ? { reference } : {}),
      ...(locale ? { locale } : {}),
      routeKeys,
      fidelityScore: null,
      _prov: prov(ref ?? 'stages/*/stage-spec.json', exists ? {} : { confidence: 'low', note: 'no design file in the run for this archetype' }),
    });
  }
  const archetypesFile: ArchetypesFile = { schemaVersion: 1, archetypes };
  await writeJson(briefPath(root, BRIEF_PATHS.archetypes), archetypesFile);
  counts.archetypes = archetypes.length;

  // ---- content model: the P2 model as-is, the stage's documents verbatim
  const model = path.join(runDir, 'content-model', 'artifacts', 'CONTENT-MODEL.json');
  if (isFile(model)) await cp(model, briefPath(root, BRIEF_PATHS.model));
  else warnings.push('the run has no content-model/artifacts/CONTENT-MODEL.json');
  const docsDir = path.join(resources(base), 'content_model');
  for (const doc of (await listFilesRecursive(docsDir)).filter((d) => d.endsWith('.md') && !d.includes('/'))) {
    await mkdir(briefPath(root, BRIEF_PATHS.modelDocs), { recursive: true });
    await cp(path.join(docsDir, doc), path.join(briefPath(root, BRIEF_PATHS.modelDocs), doc));
  }
  counts.modelDocs = (await listFilesRecursive(briefPath(root, BRIEF_PATHS.modelDocs))).length;
  const locations = path.join(resources(base), 'locations.json');
  if (isFile(locations)) await cp(locations, briefPath(root, BRIEF_PATHS.locations));

  const sectionProv = (ref: string) => prov(ref);
  manifest.sections.sitemap = { status: 'present', _prov: sectionProv('stages/*/stage-spec.json#/routes') };
  manifest.sections.design = { status: 'present', _prov: sectionProv(rel(base, 'html_design')) };
  manifest.sections.content = { status: counts.contentPages > 0 ? 'present' : 'missing', _prov: sectionProv(rel(base, 'content_source')) };
  manifest.sections.contentModel = { status: isFile(model) || counts.modelDocs > 0 ? 'present' : 'missing', _prov: sectionProv('content-model/artifacts/CONTENT-MODEL.json + content_model/*.md') };
  manifest.sections.compiled = { status: 'missing' };
  if (!manifest.project.primaryLanguage) manifest.project.primaryLanguage = primary;
  return counts;
}
