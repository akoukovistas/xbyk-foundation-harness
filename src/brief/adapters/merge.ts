// Applies one adapter's Contribution to a brief (plan section 1-2: several sources merge into one brief).
//
// The rule is provenance-confidence: where two sources say different things about the same entry, the one with the
// higher trust wins (a human edit over anything, then high over medium over low confidence; for archetypes a
// captured reference over a generated one over none). Every disagreement is written to readiness/CONFLICTS.json,
// never settled silently: a decided one as resolved with the reason (readiness lists it as FYI), a tie as unresolved
// (readiness blocks until the owner or the agent settles it). The losing copy of a page or a file is kept under
// sources/<id>/alternates/ so the conflict can point at it.
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { formatFrontMatter, parseFrontMatter } from '../frontmatter.ts';
import { INSTRUCTIONS_TEMPLATE, initBrief } from '../init.ts';
import {
  BRIEF_PATHS, BriefError, briefPath, hashBytes, hashFile, isFile, listFilesRecursive, loadBrief, readJson, writeJson,
} from '../load.ts';
import type {
  Archetype, ArchetypesFile, AssetManifest, BriefManifest, BriefRoute, ConflictsFile, NavigationFile, NavigationItem, Prov, RoutesFile, Scope,
  SourcesFile, TokensFile,
} from '../types.ts';
import { packageVersion, type Contribution } from './common.ts';

export interface MergeOptions {
  brand?: string;
  prefix?: string;
}

export interface MergeResult {
  sourceId: string;
  created: boolean;
  conflicts: { added: number; unresolved: number };
  warnings: string[];
}

const ARCHETYPE_RANK: Record<Archetype['status'], number> = { captured: 4, 'captured-unverified': 3, generated: 2, missing: 1 };

/** How far an entry can be trusted: a human edit beats everything, then confidence. */
export function trustOf(prov: Prov | undefined): number {
  if (!prov) return 0;
  if (prov.method === 'human' || prov.source === 'human') return 4;
  return { high: 3, medium: 2, low: 1 }[prov.confidence] ?? 0;
}

type Verdict = 'replace' | 'keep' | 'tie';

function decide(existing: Prov | undefined, incoming: Prov | undefined): Verdict {
  const a = trustOf(existing);
  const b = trustOf(incoming);
  return b > a ? 'replace' : b < a ? 'keep' : 'tie';
}

function describe(prov: Prov | undefined): string {
  return prov ? `${prov.source} (${prov.method}, ${prov.confidence})` : 'no provenance';
}

class ConflictLog {
  readonly file: ConflictsFile;
  added = 0;
  unresolved = 0;
  private next: number;

  constructor(file: ConflictsFile | undefined) {
    this.file = file ?? { schemaVersion: 1, conflicts: [] };
    this.next = this.file.conflicts.reduce((max, c) => Math.max(max, Number(/^C-(\d+)$/.exec(c.id)?.[1] ?? 0)), 0) + 1;
  }

  /** Records a disagreement settled by provenance (resolved) or left for a person (tie). */
  record(topic: string, where: string, verdict: Verdict, existing: { prov?: Prov; value: string }, incoming: { prov?: Prov; value: string }): void {
    const options = [`keep ${existing.value} from ${describe(existing.prov)}`, `take ${incoming.value} from ${describe(incoming.prov)}`];
    const id = `C-${String(this.next++).padStart(2, '0')}`;
    if (verdict === 'tie') {
      this.file.conflicts.push({ id, topic, where, options, resolved: false });
      this.unresolved++;
    } else {
      const winner = verdict === 'replace' ? incoming : existing;
      this.file.conflicts.push({ id, topic, where, options, resolved: true, resolution: `kept ${winner.value} from ${describe(winner.prov)}: higher trust (prepare merge rule)` });
    }
    this.added++;
  }

  /** A disagreement with no provenance on either side to settle it. */
  open(topic: string, where: string, options: string[]): void {
    this.file.conflicts.push({ id: `C-${String(this.next++).padStart(2, '0')}`, topic, where, options, resolved: false });
    this.added++;
    this.unresolved++;
  }
}

function show(value: unknown): string {
  const text = JSON.stringify(value);
  return text === undefined ? 'nothing' : text.length > 80 ? `${text.slice(0, 77)}...` : text;
}

const normaliseText = (text: string) => text.replace(/\r\n/g, '\n').trim();

/** The value with every `_prov` removed: two sources saying the same thing are not a conflict. */
function withoutProv(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutProv);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).filter(([key]) => key !== '_prov').map(([key, v]) => [key, withoutProv(v)]));
  return value;
}

// ------------------------------------------------------------------------------------------------- the brief ---

async function openBrief(root: string, c: Contribution, options: MergeOptions, log: ConflictLog | null, warnings: string[]): Promise<{ manifest: BriefManifest; created: boolean }> {
  if (!isFile(briefPath(root, BRIEF_PATHS.manifest))) {
    const brand = options.brand ?? c.project.brand;
    const prefix = options.prefix ?? c.project.prefix;
    if (!brand || !prefix) {
      throw new BriefError(`the ${c.kind} source does not say the brand and the project prefix; run kfb init first, or pass --brand and --prefix`);
    }
    if (!options.brand || !options.prefix) warnings.push(`the brief was created with brand '${brand}' and prefix '${prefix}' as the ${c.kind} source suggests; check them (kfb init lets you set both)`);
    const manifest = await initBrief(root, { brand, prefix, sourceUrl: c.project.sourceUrl, primaryLanguage: c.project.primaryLanguage });
    return { manifest, created: true };
  }
  const { manifest } = await loadBrief(root);
  if (manifest.precompiled) {
    throw new BriefError(`${root} holds precompiled POC stage specs (prepare --mode passthrough); other sources cannot merge into them. Prepare the POC run with --mode decompose, or use a new brief.`);
  }
  const project = manifest.project;
  for (const key of ['brand', 'prefix', 'sourceUrl', 'primaryLanguage'] as const) {
    const incoming = key === 'brand' || key === 'prefix' ? options[key] ?? c.project[key] : c.project[key];
    if (incoming === undefined) continue;
    if (project[key] === undefined) {
      (project as Record<string, string>)[key] = incoming;
    } else if (project[key] !== incoming && log) {
      log.open(`project ${key}: the brief says '${project[key]}', the ${c.kind} source says '${incoming}'`, 'brief.json project', [`keep '${project[key]}'`, `use '${incoming}'`]);
    }
  }
  return { manifest, created: false };
}

// ---------------------------------------------------------------------------------------------------- routes ---

function mergeRoutes(existing: BriefRoute[], incoming: BriefRoute[], log: ConflictLog, sourceKind: string): { routes: BriefRoute[]; pageKeys: Map<string, string> } {
  const routes = existing.map((r) => structuredClone(r));
  // A source that knows no channel joins the channel every existing route is on.
  const channels = [...new Set(routes.map((r) => r.channel ?? ''))];
  const adopt = channels.length === 1 && channels[0] !== '' ? channels[0] : undefined;
  const pageKeys = new Map<string, string>();
  for (const original of incoming) {
    const route = structuredClone(original);
    if (route.channel === undefined && adopt) route.channel = adopt;
    const match = routes.find((r) => (r.channel ?? '') === (route.channel ?? '') && r.routeKey === route.routeKey);
    if (!match) {
      routes.push(route);
      pageKeys.set(route.routeKey, route.pageKey);
      continue;
    }
    pageKeys.set(route.routeKey, match.pageKey);
    const where = `${BRIEF_PATHS.routes} route ${route.routeKey}`;
    for (const field of ['archetype', 'parentRouteKey', 'navOrder', 'container', 'inSitemap', 'pageType', 'template'] as const) {
      const a = match[field];
      const b = route[field];
      if (b === undefined || b === null || a === b) continue;
      if (a === undefined || a === null) {
        (match as unknown as Record<string, unknown>)[field] = b;
        continue;
      }
      const verdict = decide(match._prov, route._prov);
      log.record(`route "${route.routeKey}" ${field}: the brief and the ${sourceKind} source disagree`, where, verdict, { prov: match._prov, value: show(a) }, { prov: route._prov, value: show(b) });
      if (verdict === 'replace') (match as unknown as Record<string, unknown>)[field] = b;
    }
    for (const [culture, variant] of Object.entries(route.variants)) {
      const have = match.variants[culture];
      if (!have) {
        match.variants[culture] = { ...variant, ...(variant.content ? { content: `${match.pageKey}/${culture}.md` } : {}) };
        continue;
      }
      for (const field of ['path', 'title', 'slug', 'sourceUrl', 'design', 'mode'] as const) {
        const a = have[field];
        const b = variant[field];
        if (b === undefined || a === b) continue;
        if (a === undefined) {
          (have as unknown as Record<string, unknown>)[field] = b;
          continue;
        }
        const verdict = decide(match._prov, route._prov);
        log.record(`route "${route.routeKey}" (${culture}) ${field}: the brief and the ${sourceKind} source disagree`, where, verdict, { prov: match._prov, value: show(a) }, { prov: route._prov, value: show(b) });
        if (verdict === 'replace') (have as unknown as Record<string, unknown>)[field] = b;
      }
      if (variant.content && !have.content) have.content = `${match.pageKey}/${culture}.md`;
    }
  }
  return { routes, pageKeys };
}

// ----------------------------------------------------------------------------------------------------- pages ---

async function mergePages(root: string, sourceId: string, c: Contribution, pageKeys: Map<string, string>, log: ConflictLog): Promise<number> {
  let written = 0;
  for (const page of c.pages) {
    const routeKey = typeof page.frontMatter.routeKey === 'string' ? page.frontMatter.routeKey : undefined;
    const pageKey = (routeKey && pageKeys.get(routeKey)) ?? page.pageKey;
    const frontMatter = { ...page.frontMatter, pageKey };
    const relative = `${BRIEF_PATHS.pages}/${pageKey}/${page.culture}.md`;
    const target = briefPath(root, relative);
    const text = formatFrontMatter(frontMatter) + page.body;
    if (!isFile(target)) {
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, text, 'utf8');
      written++;
      continue;
    }
    const current = parseFrontMatter(await readFile(target, 'utf8'));
    if (normaliseText(current.body) === normaliseText(page.body)) continue;
    const currentProv = (current.data?._prov ?? undefined) as Prov | undefined;
    const verdict = decide(currentProv, page.frontMatter._prov);
    const alternate = `sources/${sourceId}/alternates/${relative}`;
    if (verdict === 'replace') {
      await mkdir(path.dirname(briefPath(root, alternate)), { recursive: true });
      await cp(target, briefPath(root, alternate));
      await writeFile(target, text, 'utf8');
      written++;
    } else {
      await mkdir(path.dirname(briefPath(root, alternate)), { recursive: true });
      await writeFile(briefPath(root, alternate), text, 'utf8');
    }
    log.record(`copy of ${pageKey} (${page.culture}): two sources give different text`, `${relative}; the other copy is ${alternate}`, verdict,
      { prov: currentProv, value: 'the brief\'s copy' }, { prov: page.frontMatter._prov, value: `the ${c.kind} copy` });
  }
  return written;
}

// ----------------------------------------------------------------------------------------------------- files ---

async function copyFiles(root: string, sourceId: string, c: Contribution, log: ConflictLog, written: string[] = []): Promise<number> {
  let copied = 0;
  for (const file of c.files) {
    const target = briefPath(root, file.to);
    const bytes = file.text !== undefined ? Buffer.from(file.text, 'utf8') : await readFile(file.from);
    if (isFile(target)) {
      if ((await hashFile(target)) === hashBytes(bytes)) continue;
      // The custom-instructions template kfb init wrote holds nothing yet: a source's instructions fill it in.
      if (file.to === BRIEF_PATHS.instructions && (await readFile(target, 'utf8')).replace(/\r\n/g, '\n') === INSTRUCTIONS_TEMPLATE) {
        await writeFile(target, bytes);
        written.push(file.to);
        copied++;
        continue;
      }
      if (file.to.startsWith(`sources/${sourceId}/`)) {
        await writeFile(target, bytes);
        continue;
      }
      const alternate = `sources/${sourceId}/alternates/${file.to}`;
      await mkdir(path.dirname(briefPath(root, alternate)), { recursive: true });
      await writeFile(briefPath(root, alternate), bytes);
      log.open(`${file.to}: the ${c.kind} source has a different file at this path`, `${file.to}; the other copy is ${alternate}`, ['keep the brief\'s file', `replace it with ${alternate}`]);
      continue;
    }
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, bytes);
    if (!file.to.startsWith(`sources/${sourceId}/`)) written.push(file.to);
    copied++;
  }
  return copied;
}

// ---------------------------------------------------------------------------------------------------- design ---

function mergeArchetypes(existing: Archetype[], incoming: Archetype[], log: ConflictLog, sourceKind: string): Archetype[] {
  const out = existing.map((a) => structuredClone(a));
  for (const archetype of incoming) {
    const match = out.find((a) => a.id === archetype.id);
    if (!match) {
      out.push(structuredClone(archetype));
      continue;
    }
    match.routeKeys = [...new Set([...(match.routeKeys ?? []), ...(archetype.routeKeys ?? [])])];
    if (archetype.status === 'missing' || !archetype.reference) continue;
    if (match.status === 'missing' || !match.reference) {
      Object.assign(match, { status: archetype.status, reference: archetype.reference, locale: archetype.locale, fidelityScore: archetype.fidelityScore ?? null, _prov: archetype._prov });
      continue;
    }
    if (match.reference === archetype.reference && match.status === archetype.status) continue;
    const rank = ARCHETYPE_RANK[archetype.status] - ARCHETYPE_RANK[match.status];
    const verdict: Verdict = rank > 0 ? 'replace' : rank < 0 ? 'keep' : decide(match._prov, archetype._prov);
    log.record(`archetype "${archetype.id}": two design references (${match.status} vs ${archetype.status})`, BRIEF_PATHS.archetypes, verdict,
      { prov: match._prov, value: `${match.reference} (${match.status})` }, { prov: archetype._prov, value: `${archetype.reference} (${archetype.status}) from ${sourceKind}` });
    if (verdict === 'replace') Object.assign(match, { status: archetype.status, reference: archetype.reference, locale: archetype.locale, fidelityScore: archetype.fidelityScore ?? null, _prov: archetype._prov });
  }
  return out;
}

function mergeMenus(existing: NavigationFile['menus'], incoming: NavigationFile['menus'], log: ConflictLog, sourceKind: string): NavigationFile['menus'] {
  const out = existing.map((m) => structuredClone(m));
  const channels = [...new Set(out.map((m) => m.channel ?? ''))];
  const adopt = channels.length === 1 && channels[0] !== '' ? channels[0] : undefined;
  for (const original of incoming) {
    const menu = structuredClone(original);
    if (menu.channel === undefined && adopt) menu.channel = adopt;
    const index = out.findIndex((m) => m.id === menu.id && (m.channel ?? '') === (menu.channel ?? ''));
    if (index < 0) {
      out.push(menu);
      continue;
    }
    if (JSON.stringify(out[index].items) === JSON.stringify(menu.items)) continue;
    if (out[index].items.length === 0) {
      out[index] = menu;
      continue;
    }
    // Item by item: a link the menu lacks is added at the end of its level (another source knowing more is not a
    // disagreement); the same link with another label is one, settled by provenance. The existing order stands.
    const existingProv = out[index]._prov;
    const keyOf = (item: NavigationItem) => item.routeKey ?? item.href ?? `label:${item.label ?? ''}`;
    const find = (items: NavigationItem[], key: string): NavigationItem | undefined => {
      for (const item of items) {
        if (keyOf(item) === key) return item;
        const nested = find(item.children ?? [], key);
        if (nested) return nested;
      }
      return undefined;
    };
    const mergeLevel = (target: NavigationItem[], incomingItems: NavigationItem[]) => {
      for (const item of incomingItems) {
        const match = find(out[index].items, keyOf(item));
        if (!match) {
          target.push(structuredClone(item));
          continue;
        }
        if (item.label && match.label && item.label !== match.label) {
          const verdict = decide(existingProv, menu._prov);
          log.record(`menu "${menu.id}" item ${keyOf(item)}: the brief and the ${sourceKind} source label it differently`, BRIEF_PATHS.navigation, verdict,
            { prov: existingProv, value: `"${match.label}"` }, { prov: menu._prov, value: `"${item.label}"` });
          if (verdict === 'replace') match.label = item.label;
        }
        if (item.children?.length) mergeLevel((match.children ??= []), item.children);
      }
    };
    mergeLevel(out[index].items, menu.items);
  }
  return out;
}

async function mergeTokens(root: string, incoming: TokensFile, log: ConflictLog, sourceKind: string): Promise<void> {
  const file = briefPath(root, BRIEF_PATHS.tokens);
  if (!isFile(file)) {
    await writeJson(file, incoming);
    return;
  }
  const current = await readJson<TokensFile>(file);
  if (JSON.stringify(withoutProv(current)) === JSON.stringify(withoutProv(incoming))) return;
  const verdict = decide(current._prov, incoming._prov);
  log.record(`design tokens: the brief already has tokens and the ${sourceKind} source derived another set`, BRIEF_PATHS.tokens, verdict,
    { prov: current._prov, value: 'the brief\'s tokens' }, { prov: incoming._prov, value: `the ${sourceKind} tokens` });
  if (verdict === 'replace') await writeJson(file, incoming);
}

async function mergeAssets(root: string, incoming: NonNullable<Contribution['assets']>, prov: Prov): Promise<void> {
  const file = briefPath(root, BRIEF_PATHS.assetManifest);
  const current: AssetManifest = isFile(file) ? await readJson<AssetManifest>(file) : { assets: [], dropped: [], _prov: prov };
  const known = new Set(current.assets.map((a) => a.file));
  for (const asset of incoming.entries) if (!known.has(asset.file)) current.assets.push(asset);
  current.dropped = [...(current.dropped ?? []), ...incoming.dropped];
  await writeJson(file, current);
}

// ----------------------------------------------------------------------------------------------------- model ---

async function mergeModel(root: string, manifest: BriefManifest, model: NonNullable<Contribution['model']>, log: ConflictLog, sourceKind: string): Promise<boolean> {
  const file = briefPath(root, BRIEF_PATHS.model);
  if (!isFile(file)) {
    await writeJson(file, model.data);
    manifest.sections.contentModel = { status: 'present', _prov: model.prov };
    return true;
  }
  const current = await readJson<unknown>(file);
  if (JSON.stringify(current) === JSON.stringify(model.data)) return false;
  const existingProv = manifest.sections.contentModel?._prov;
  const verdict = decide(existingProv, model.prov);
  log.record(`content model: the brief already has content-model/model.json and the ${sourceKind} source brings another`, BRIEF_PATHS.model, verdict,
    { prov: existingProv, value: 'the brief\'s model' }, { prov: model.prov, value: `the ${sourceKind} model` });
  if (verdict === 'replace') {
    await writeJson(file, model.data);
    manifest.sections.contentModel = { status: 'present', _prov: model.prov };
    return true;
  }
  return false;
}

// ----------------------------------------------------------------------------------------------------- scope ---

function mergeLanguages(scope: Scope, detected: string[], primary: string, log: ConflictLog, sourceKind: string): void {
  const extra = [...new Set(detected)].filter((c) => c !== primary);
  if (extra.length === 0) return;
  const languages = scope.languages;
  const known = new Set([...(languages.detected ?? []), ...(languages.requested ?? []), ...(languages.unrequested ?? [])]);
  const fresh = extra.filter((c) => !known.has(c));
  if (fresh.length === 0) return;
  languages.detected = [...new Set([...(languages.detected ?? []), ...fresh])];
  if (languages.decision === 'none-detected') {
    // Something was detected now: the owner decides (R-08). Never picked for them.
    languages.decision = 'unconfirmed';
    languages.unrequested = [...new Set([...(languages.unrequested ?? []), ...fresh])];
    delete languages.decidedBy;
  } else if (languages.decision !== 'unconfirmed') {
    log.open(`languages: the ${sourceKind} source also serves ${fresh.join(', ')}, which the recorded decision (${languages.decision}) did not cover`, BRIEF_PATHS.scope,
      [`keep the decision (${languages.decision})`, 'ask the owner again (kfb confirm --languages ...)']);
  }
}

// ------------------------------------------------------------------------------------------------- the merge ---

function navMenusFromBrief(file: NavigationFile | undefined): NavigationFile['menus'] {
  return file?.menus ?? [];
}

/** Applies the contribution, records the source, and returns what happened. The source id is chosen by the caller. */
export async function applyContribution(dir: string, sourceId: string, c: Contribution, options: MergeOptions = {}): Promise<MergeResult> {
  const root = path.resolve(dir);
  const warnings = [...c.warnings];
  const existingConflicts = isFile(briefPath(root, BRIEF_PATHS.conflicts)) ? await readJson<ConflictsFile>(briefPath(root, BRIEF_PATHS.conflicts)) : undefined;
  const log = new ConflictLog(existingConflicts);
  const { manifest, created } = await openBrief(root, c, options, log, warnings);
  const primary = manifest.project.primaryLanguage ?? 'en-US';
  const prov: Prov = { source: sourceId, ref: c.ref, method: c.kind === 'staged' ? 'agentic' : 'deterministic', confidence: c.kind === 'staged' ? 'medium' : 'high' };

  // ---- sitemap
  const routesFile = isFile(briefPath(root, BRIEF_PATHS.routes)) ? await readJson<RoutesFile>(briefPath(root, BRIEF_PATHS.routes)) : { schemaVersion: 1 as const, routes: [] };
  const { routes, pageKeys } = mergeRoutes(routesFile.routes, c.routes, log, c.kind);
  await writeJson(briefPath(root, BRIEF_PATHS.routes), { schemaVersion: 1, routes } satisfies RoutesFile);
  const navigation = isFile(briefPath(root, BRIEF_PATHS.navigation)) ? await readJson<NavigationFile>(briefPath(root, BRIEF_PATHS.navigation)) : undefined;
  const menus = mergeMenus(navMenusFromBrief(navigation), c.menus, log, c.kind);
  await writeJson(briefPath(root, BRIEF_PATHS.navigation), { schemaVersion: 1, menus } satisfies NavigationFile);

  // ---- content, files, design
  const pagesWritten = await mergePages(root, sourceId, c, pageKeys, log);
  const written: string[] = [];
  const filesCopied = await copyFiles(root, sourceId, c, log, written);
  if (c.tokens) await mergeTokens(root, c.tokens, log, c.kind);
  if (c.assets) await mergeAssets(root, c.assets, prov);
  const archetypesFile = isFile(briefPath(root, BRIEF_PATHS.archetypes)) ? await readJson<ArchetypesFile>(briefPath(root, BRIEF_PATHS.archetypes)) : { schemaVersion: 1 as const, archetypes: [] };
  const archetypes = mergeArchetypes(archetypesFile.archetypes, c.archetypes, log, c.kind);
  await writeJson(briefPath(root, BRIEF_PATHS.archetypes), { schemaVersion: 1, archetypes } satisfies ArchetypesFile);

  // ---- model
  if (c.model) await mergeModel(root, manifest, c.model, log, c.kind);

  // ---- scope
  const scopeFile = briefPath(root, BRIEF_PATHS.scope);
  if (isFile(scopeFile) && c.detectedLanguages.length > 0) {
    const scope = await readJson<Scope>(scopeFile);
    mergeLanguages(scope, c.detectedLanguages, primary, log, c.kind);
    await writeJson(scopeFile, scope);
  }

  // ---- conflicts
  if (log.added > 0) await writeJson(briefPath(root, BRIEF_PATHS.conflicts), log.file);

  // ---- sections: what the brief now holds, whoever brought it
  const sectionProv = (ref: string) => ({ ...prov, ref });
  if (routes.length > 0 && manifest.sections.sitemap?.status !== 'present') manifest.sections.sitemap = { status: 'present', _prov: sectionProv(`${c.ref} (routes)`) };
  const hasDesign = archetypes.some((a) => a.status !== 'missing') || isFile(briefPath(root, BRIEF_PATHS.tokens));
  if (hasDesign && manifest.sections.design?.status !== 'present') manifest.sections.design = { status: 'present', _prov: sectionProv(`${c.ref} (design)`) };
  const pageCount = (await listFilesRecursive(briefPath(root, BRIEF_PATHS.pages))).filter((f) => f.endsWith('.md')).length;
  if (pageCount > 0 && manifest.sections.content?.status !== 'present') manifest.sections.content = { status: 'present', _prov: sectionProv(`${c.ref} (content)`) };
  // A feature section the source brought (features/<id>/pack.json) is listed so the brief loads it.
  for (const file of c.files) {
    const feature = new RegExp(`^${BRIEF_PATHS.features}/([^/]+)/pack\\.json$`).exec(file.to)?.[1];
    if (feature && !manifest.features.some((f) => f.id === feature)) manifest.features.push({ id: feature });
  }
  if (!isFile(briefPath(root, BRIEF_PATHS.model))) {
    const modelFollowUp = c.followUps.find((f) => f.step === 'model');
    if (modelFollowUp && manifest.sections.contentModel?.status !== 'present') {
      manifest.sections.contentModel = { status: 'missing', _prov: { ...sectionProv(modelFollowUp.refs?.[0] ?? c.ref), confidence: 'low', note: `needs the model step (kfb model): ${modelFollowUp.reason}` } };
    }
  }

  // ---- the source record
  const sourcesFile: SourcesFile = isFile(briefPath(root, BRIEF_PATHS.sources)) ? await readJson<SourcesFile>(briefPath(root, BRIEF_PATHS.sources)) : { schemaVersion: 1, sources: [] };
  // A re-import under the same id (a staged folder imported again) replaces its record instead of adding one.
  sourcesFile.sources = sourcesFile.sources.filter((s) => s.id !== sourceId);
  manifest.sources = manifest.sources.filter((s) => s.id !== sourceId);
  sourcesFile.sources.push({
    id: sourceId, kind: c.kind, ref: c.ref, ...(c.mode ? { mode: c.mode } : {}), adapter: c.kind, adapterVersion: await packageVersion(),
    importedAt: new Date().toISOString(), copied: c.files.some((f) => f.to.startsWith(`sources/${sourceId}/`)), files: c.sourceFiles,
    ...(c.counts.skipped ? { skipped: c.counts.skipped } : {}),
    ...(written.length > 0 ? { written } : {}),
    ...(c.followUps.length > 0 ? { followUps: c.followUps } : {}),
  });
  await writeJson(briefPath(root, BRIEF_PATHS.sources), sourcesFile);
  manifest.sources.push({ id: sourceId, kind: c.kind, ...(c.mode ? { mode: c.mode } : {}) });
  delete manifest.readiness;
  await writeJson(briefPath(root, BRIEF_PATHS.manifest), manifest);

  c.counts.pagesWritten = pagesWritten;
  c.counts.filesCopied = filesCopied;
  if (log.unresolved > 0) warnings.push(`${log.unresolved} unresolved conflict(s) recorded in ${BRIEF_PATHS.conflicts}; kfb ready lists them under "You must decide"`);
  return { sourceId, created, conflicts: { added: log.added, unresolved: log.unresolved }, warnings };
}

/**
 * Takes one source back out of the brief, so the same source can be imported again without disagreeing with itself:
 * its routes, archetypes, menus, tokens, model, asset entries and pages (by _prov.source), the files it wrote
 * (SOURCES.json `written`), its folder under sources/, and the unresolved conflicts it raised. Resolved conflicts stay
 * as history. What another source holds is never touched. Used for a staged folder imported again after a fix.
 */
export async function retractSource(dir: string, sourceId: string): Promise<{ removed: number }> {
  const root = path.resolve(dir);
  let removed = 0;
  const fromSource = (prov: Prov | undefined) => prov?.source === sourceId;
  const sourcesPath = briefPath(root, BRIEF_PATHS.sources);
  const record = isFile(sourcesPath) ? (await readJson<SourcesFile>(sourcesPath)).sources.find((s) => s.id === sourceId) : undefined;
  if (!record) return { removed };

  const filter = async (relative: string, key: string, keep: (item: { _prov?: Prov }) => boolean) => {
    const file = briefPath(root, relative);
    if (!isFile(file)) return;
    const data = await readJson<Record<string, unknown>>(file);
    const items = (data[key] as { _prov?: Prov }[] | undefined) ?? [];
    const kept = items.filter(keep);
    removed += items.length - kept.length;
    data[key] = kept;
    await writeJson(file, data);
  };
  await filter(BRIEF_PATHS.routes, 'routes', (r) => !fromSource(r._prov));
  await filter(BRIEF_PATHS.archetypes, 'archetypes', (a) => !fromSource(a._prov));
  await filter(BRIEF_PATHS.navigation, 'menus', (m) => !fromSource(m._prov));
  await filter(BRIEF_PATHS.assetManifest, 'assets', (a) => !fromSource(a._prov));

  const tokensFile = briefPath(root, BRIEF_PATHS.tokens);
  if (isFile(tokensFile) && fromSource((await readJson<TokensFile>(tokensFile))._prov)) {
    await rm(tokensFile);
    removed++;
  }
  const manifestFile = briefPath(root, BRIEF_PATHS.manifest);
  const manifest = await readJson<BriefManifest>(manifestFile);
  if (fromSource(manifest.sections.contentModel?._prov) && isFile(briefPath(root, BRIEF_PATHS.model))) {
    await rm(briefPath(root, BRIEF_PATHS.model));
    delete manifest.sections.contentModel;
    removed++;
  }
  const pagesDir = briefPath(root, BRIEF_PATHS.pages);
  for (const relative of (await listFilesRecursive(pagesDir)).filter((f) => f.endsWith('.md'))) {
    const file = path.join(pagesDir, ...relative.split('/'));
    const prov = parseFrontMatter(await readFile(file, 'utf8')).data?._prov as Prov | undefined;
    if (fromSource(prov)) {
      await rm(file);
      removed++;
    }
  }
  for (const relative of record.written ?? []) {
    const file = briefPath(root, relative);
    if (isFile(file)) {
      await rm(file);
      removed++;
    }
  }
  await rm(briefPath(root, `sources/${sourceId}`), { recursive: true, force: true });

  const conflictsFile = briefPath(root, BRIEF_PATHS.conflicts);
  if (isFile(conflictsFile)) {
    const conflicts = await readJson<ConflictsFile>(conflictsFile);
    const mine = (c: ConflictsFile['conflicts'][number]) => !c.resolved
      && ((c.where ?? '').includes(`sources/${sourceId}/`) || (c.options ?? []).some((o) => o.includes(` from ${sourceId} (`)));
    conflicts.conflicts = conflicts.conflicts.filter((c) => !mine(c));
    await writeJson(conflictsFile, conflicts);
  }
  delete manifest.readiness;
  await writeJson(manifestFile, manifest);
  return { removed };
}
