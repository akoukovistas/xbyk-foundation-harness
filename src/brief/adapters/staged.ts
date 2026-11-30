// kfb prepare --source staged:<dir>: what an agent found in a source the tool cannot read deterministically (a Figma
// file, a codebase in any technology, a folder of notes, a design handed over as screenshots), written by the agent
// in the brief's own layout. The agent does the discovery - source code, design, content model - whatever the
// technology; this adapter is the deterministic half: it validates every staged document against the brief schemas,
// stamps provenance (method "agentic", never higher than the agent claimed, never "high" for a design reference),
// and hands a Contribution to merge.ts, so a staged source merges and conflicts like every other source.
//
// Layout (every part optional except STAGED.json; see docs/STAGING.md):
//   STAGED.json                          { schemaVersion: 1, source: "figma"|"codebase"|"notes"|..., ref, project? }
//   sitemap/routes.json, sitemap/navigation.json
//   design/tokens.json, design/archetypes.json, design/reference/**, design/assets/** (+ design/ASSET-MANIFEST.json)
//   content/pages/<pageKey>/<culture>.md
//   content-model/model.json, content-model/docs/*.md
//   scope/instructions.md
//   PROVENANCE.md                        the agent's own notes; kept as source evidence
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { parseFrontMatter } from '../frontmatter.ts';
import { BRIEF_PATHS, BriefError, hashFile, isDirectory, isFile, listFilesRecursive, validateBriefDocument, type SchemaKind } from '../load.ts';
import type {
  Archetype, ArchetypesFile, AssetManifest, BriefRoute, Confidence, NavigationFile, Prov, RoutesFile, TokensFile,
} from '../types.ts';
import { checkModel } from './content-model.ts';
import { emptyContribution, isSecretPath, normaliseCulture, type Contribution } from './common.ts';

export const STAGED_MANIFEST = 'STAGED.json';

export interface StagedManifest {
  schemaVersion: 1;
  /** What the agent read: figma, codebase, notes, screenshots, ... (free text, lowercase). */
  source: string;
  /** Where: a Figma file URL, a repository path, a document folder. */
  ref?: string;
  project?: { brand?: string; prefix?: string; sourceUrl?: string; primaryLanguage?: string };
}

const CONFIDENCE_RANK: Record<Confidence, number> = { low: 0, medium: 1, high: 2 };

/** The agent's _prov kept where it is honest: source and method are the tool's to say, confidence is capped. */
function stamp(sourceId: string, ref: string, claimed: unknown, cap: Confidence = 'high', fallback: Confidence = 'medium'): Prov {
  const given = (claimed && typeof claimed === 'object' ? claimed : {}) as Partial<Prov>;
  const wanted: Confidence = given.confidence && given.confidence in CONFIDENCE_RANK ? given.confidence : fallback;
  const confidence = CONFIDENCE_RANK[wanted] > CONFIDENCE_RANK[cap] ? cap : wanted;
  const prov: Prov = { source: sourceId, ref: typeof given.ref === 'string' && given.ref !== '' ? given.ref : ref, method: 'agentic', confidence };
  if (given.placeholder === true) prov.placeholder = true;
  if (typeof given.note === 'string' && given.note !== '') prov.note = given.note;
  return prov;
}

async function readStagedJson(dir: string, relative: string): Promise<unknown> {
  const file = path.join(dir, ...relative.split('/'));
  try {
    return JSON.parse((await readFile(file, 'utf8')).replace(/^﻿/, ''));
  } catch (error) {
    throw new BriefError(`staged ${relative} is not readable JSON: ${(error as Error).message}`);
  }
}

/**
 * The route whose copy a reference shows: the one route linked to it; else the archetype's only route; else the
 * route whose pageKey is the reference's file name, the route the reference's provenance names, or the route whose
 * title is the page's <title>. Undefined when none of these settles it.
 */
function representativeOf(archetype: Archetype, routes: BriefRoute[], linked: BriefRoute[], html: string): BriefRoute | undefined {
  if (linked.length === 1) return linked[0];
  const members = routes.filter((r) => (archetype.routeKeys ?? []).includes(r.routeKey) || linked.includes(r));
  if (members.length === 1) return members[0];
  const base = path.posix.basename(archetype.reference ?? '').replace(/\.html?$/i, '');
  const byFile = members.filter((r) => r.pageKey === base || r.routeKey === base);
  if (byFile.length === 1) return byFile[0];
  const ref = typeof archetype._prov?.ref === 'string' ? archetype._prov.ref : '';
  // Path segments of the ref (e.g. "build output i-dont-trust-software-without-versions/index.html").
  const segments = new Set(ref.toLowerCase().split(/[^a-z0-9_-]+/).filter(Boolean));
  const named = members.filter((r) => segments.has(r.routeKey.toLowerCase().split('/').pop() ?? '') || segments.has(r.pageKey.toLowerCase()));
  if (named.length === 1) return named[0];
  const title = normaliseTitle(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '');
  if (title) {
    const titled = members.filter((r) => Object.values(r.variants).some((v) => {
      const own = normaliseTitle(v.title ?? '');
      return own.length > 0 && (title === own || title.startsWith(`${own} |`) || title.startsWith(`${own} -`) || title.startsWith(`${own} –`));
    }));
    if (titled.length === 1) return titled[0];
  }
  return undefined;
}

/** A title compared loosely: entities and typographic quotes as plain ones, spaces collapsed, lower case. */
function normaliseTitle(text: string): string {
  return text.replace(/&amp;/g, '&').replace(/&#39;|&rsquo;|&lsquo;|[‘’]/g, "'").replace(/&quot;|[“”]/g, '"')
    .replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * A stylesheet, page or script that is really a JSON document (seen: a capture script that wrote a Node Buffer with
 * JSON.stringify, {"type":"Buffer","data":[...]}) imports cleanly and leaves the reference unstyled, so every design
 * comparison fails. Only text types are read; images and fonts are left alone.
 */
async function textFileProblem(file: string, relative: string): Promise<string | undefined> {
  if (!/\.(css|html?|js|mjs|svg)$/i.test(relative)) return undefined;
  const head = (await readFile(file, 'utf8')).slice(0, 4096).trimStart();
  if (!head.startsWith('{') && !head.startsWith('[')) return undefined;
  if (/^\{\s*"type"\s*:\s*"Buffer"/.test(head)) return `${relative}: holds a serialised Node Buffer ({"type":"Buffer","data":[...]}), not its text; write the bytes themselves (writeFile(path, buffer))`;
  if (!/\.css$/i.test(relative)) return undefined;
  try {
    JSON.parse(await readFile(file, 'utf8'));
    return `${relative}: is a JSON document, not a stylesheet`;
  } catch {
    return undefined;
  }
}

function requireValid(kind: SchemaKind, relative: string, data: unknown, problems: string[]): void {
  for (const problem of validateBriefDocument(kind, data)) problems.push(`${relative}: ${problem}`);
}

export async function stagedContribution(location: string, sourceId: string): Promise<Contribution> {
  const dir = path.resolve(location);
  if (!isDirectory(dir)) throw new BriefError(`staged folder not found: ${dir}`);
  if (!isFile(path.join(dir, STAGED_MANIFEST))) {
    throw new BriefError(`${dir} has no ${STAGED_MANIFEST}; a staged source names what was read: { "schemaVersion": 1, "source": "figma", "ref": "<file url>" } (docs/STAGING.md)`);
  }
  const manifest = await readStagedJson(dir, STAGED_MANIFEST) as Partial<StagedManifest>;
  if (manifest.schemaVersion !== 1 || typeof manifest.source !== 'string' || manifest.source.trim() === '') {
    throw new BriefError(`${STAGED_MANIFEST} needs "schemaVersion": 1 and a "source" (figma, codebase, notes, ...)`);
  }
  const what = manifest.source.trim().toLowerCase();
  // The folder is the source's ref: importing the same folder again replaces this import (kfb prepare, retractSource).
  const c = emptyContribution('staged', dir);
  c.files.push({ from: path.join(dir, STAGED_MANIFEST), to: `sources/${sourceId}/${STAGED_MANIFEST}` });
  c.warnings.push(`staged from ${what}${manifest.ref ? ` (${manifest.ref})` : ''}`);
  if (manifest.project) {
    const p = manifest.project;
    if (p.brand) c.project.brand = p.brand;
    if (p.prefix) c.project.prefix = p.prefix;
    if (p.sourceUrl) c.project.sourceUrl = p.sourceUrl;
    const culture = normaliseCulture(p.primaryLanguage);
    if (culture) c.project.primaryLanguage = culture;
  }

  const all = (await listFilesRecursive(dir)).filter((f) => f !== STAGED_MANIFEST);
  const problems: string[] = [];
  let skipped = 0;
  const has = (relative: string) => all.includes(relative);
  for (const relative of all) if (isSecretPath(relative)) skipped++;
  const files = all.filter((f) => !isSecretPath(f));
  for (const relative of files) c.sourceFiles[relative] = await hashFile(path.join(dir, ...relative.split('/')));

  // ---- routes and navigation
  const routeKeys = new Set<string>();
  if (has(BRIEF_PATHS.routes)) {
    const data = await readStagedJson(dir, BRIEF_PATHS.routes) as RoutesFile;
    for (const route of data.routes ?? []) (route as BriefRoute)._prov = stamp(sourceId, `${BRIEF_PATHS.routes}#${route.routeKey}`, route._prov);
    requireValid('routes', BRIEF_PATHS.routes, data, problems);
    c.routes = data.routes ?? [];
    for (const route of c.routes) routeKeys.add(route.routeKey);
  }
  if (has(BRIEF_PATHS.navigation)) {
    const data = await readStagedJson(dir, BRIEF_PATHS.navigation) as NavigationFile;
    for (const menu of data.menus ?? []) menu._prov = stamp(sourceId, `${BRIEF_PATHS.navigation}#${menu.id}`, menu._prov);
    requireValid('navigation', BRIEF_PATHS.navigation, data, problems);
    c.menus = data.menus ?? [];
  }

  // ---- design: tokens, archetypes and their references, assets
  if (has(BRIEF_PATHS.tokens)) {
    const data = await readStagedJson(dir, BRIEF_PATHS.tokens) as TokensFile;
    data._prov = stamp(sourceId, BRIEF_PATHS.tokens, data._prov);
    for (const list of ['palette', 'fontFamilies', 'fontFaces'] as const) {
      for (const entry of (Array.isArray(data[list]) ? data[list] : []) as Record<string, unknown>[]) entry._prov = stamp(sourceId, `${BRIEF_PATHS.tokens}#${list}`, entry._prov);
    }
    requireValid('tokens', BRIEF_PATHS.tokens, data, problems);
    c.tokens = data;
  }
  const referencePrefix = `${BRIEF_PATHS.reference}/`;
  if (has(BRIEF_PATHS.archetypes)) {
    const data = await readStagedJson(dir, BRIEF_PATHS.archetypes) as ArchetypesFile;
    for (const archetype of data.archetypes ?? []) {
      // A reference an agent made or saved is never "captured": nobody checked it renders like the original.
      if (archetype.status === 'captured') {
        archetype.status = 'captured-unverified';
        c.warnings.push(`archetype "${archetype.id}": status "captured" is recorded as "captured-unverified" (a staged reference is not verified)`);
      }
      const cap: Confidence = archetype.status === 'generated' ? 'medium' : 'high';
      archetype._prov = stamp(sourceId, `${BRIEF_PATHS.archetypes}#${archetype.id}`, archetype._prov, cap);
      if (archetype.reference && !has(`${referencePrefix}${archetype.reference}`)) {
        problems.push(`${BRIEF_PATHS.archetypes}: archetype "${archetype.id}" names ${referencePrefix}${archetype.reference}, which the staged folder does not have`);
      }
      if (archetype.status !== 'missing' && !archetype.reference) problems.push(`${BRIEF_PATHS.archetypes}: archetype "${archetype.id}" is ${archetype.status} but names no reference`);
    }
    requireValid('archetypes', BRIEF_PATHS.archetypes, data, problems);
    c.archetypes = data.archetypes ?? [];
    // Compile finds design files (and the forms on them) through the routes' own design links, and the design check
    // compares every linked route with its reference. A reference shows one route's copy, so exactly one route links
    // to it: a post linked to another post's page would fail on copy it never had.
    for (const archetype of c.archetypes) {
      if (!archetype.reference || !has(`${referencePrefix}${archetype.reference}`)) continue;
      const reference = archetype.reference;
      const linked = c.routes.filter((r) => Object.values(r.variants).some((v) => v.design === reference));
      const html = await readFile(path.join(dir, ...`${referencePrefix}${reference}`.split('/')), 'utf8');
      const representative = representativeOf(archetype, c.routes, linked, html);
      const dropped: string[] = [];
      for (const route of linked) {
        if (route === representative) continue;
        for (const variant of Object.values(route.variants)) if (variant.design === reference) delete variant.design;
        dropped.push(route.routeKey);
      }
      if (representative && !linked.includes(representative)) {
        const culture = archetype.locale && representative.variants[archetype.locale] ? archetype.locale : Object.keys(representative.variants)[0];
        const variant = culture ? representative.variants[culture] : undefined;
        if (variant && !variant.design) {
          variant.design = reference;
          c.warnings.push(`route "${representative.routeKey}" (${culture}): design set to ${reference}, the reference of archetype "${archetype.id}" whose copy it shows`);
        }
      }
      const list = (keys: string[]) => `${keys.slice(0, 3).join(', ')}${keys.length > 3 ? `, ... (${keys.length})` : ''}`;
      if (dropped.length > 0) {
        c.warnings.push(representative
          ? `design link to ${reference} kept on "${representative.routeKey}", whose copy it shows, and dropped from ${list(dropped)}: the design check compares every linked route with the reference`
          : `design link to ${reference} dropped from ${list(dropped)}: they all linked one reference and none could be told apart as the page it shows; give \`design\` to that route only`);
      } else if (!representative && (archetype.routeKeys?.length ?? 0) > 1) {
        c.warnings.push(`archetype "${archetype.id}": no route is linked to ${reference}; give \`design\` to the route whose copy it shows, or compile has no design file for this page type`);
      }
    }
  }
  const assetPrefix = `${BRIEF_PATHS.assets}/`;
  const assetFiles = files.filter((f) => f.startsWith(assetPrefix));
  if (assetFiles.length > 0 || has(BRIEF_PATHS.assetManifest)) {
    const given = has(BRIEF_PATHS.assetManifest) ? await readStagedJson(dir, BRIEF_PATHS.assetManifest) as Partial<AssetManifest> : { assets: [] };
    const byFile = new Map((given.assets ?? []).map((a) => [a.file, a]));
    const entries: AssetManifest['assets'] = [];
    for (const relative of assetFiles) {
      const file = relative.slice(assetPrefix.length);
      const entry = (byFile.get(file) ?? { file }) as Partial<AssetManifest['assets'][number]> & { file: string };
      entry._prov = stamp(sourceId, relative, entry._prov);
      entry.rights ??= 'unknown';
      entries.push(entry as AssetManifest['assets'][number]);
      byFile.delete(file);
    }
    for (const missing of byFile.keys()) problems.push(`${BRIEF_PATHS.assetManifest}: "${missing}" has no file under ${assetPrefix}`);
    requireValid('asset-manifest', BRIEF_PATHS.assetManifest, { assets: entries, _prov: stamp(sourceId, BRIEF_PATHS.assetManifest, given._prov) }, problems);
    c.assets = { entries, dropped: Array.isArray(given.dropped) ? given.dropped : [] };
  }
  for (const relative of files.filter((f) => f.startsWith(referencePrefix) || f.startsWith(assetPrefix))) {
    const from = path.join(dir, ...relative.split('/'));
    const problem = await textFileProblem(from, relative);
    if (problem) problems.push(problem);
    c.files.push({ from, to: relative });
  }

  // ---- content pages: content/pages/<pageKey>/<culture>.md
  const pagePrefix = `${BRIEF_PATHS.pages}/`;
  for (const relative of files.filter((f) => f.startsWith(pagePrefix) && f.endsWith('.md'))) {
    const parts = relative.slice(pagePrefix.length).split('/');
    if (parts.length !== 2) {
      problems.push(`${relative}: pages live at ${pagePrefix}<pageKey>/<culture>.md`);
      continue;
    }
    const [folderKey, fileName] = parts;
    const parsed = parseFrontMatter(await readFile(path.join(dir, ...relative.split('/')), 'utf8'));
    if (parsed.error || !parsed.data) {
      problems.push(`${relative}: ${parsed.error ?? 'no front matter (pageKey, culture, routeKey, title)'}`);
      continue;
    }
    const data = parsed.data;
    const culture = normaliseCulture(typeof data.culture === 'string' ? data.culture : fileName.replace(/\.md$/, ''));
    const flat: Partial<Prov> = {
      ...(typeof data._prov === 'object' && data._prov ? data._prov as Partial<Prov> : {}),
      ...(typeof data.confidence === 'string' ? { confidence: data.confidence as Confidence } : {}),
      ...(data.placeholder === true ? { placeholder: true } : {}),
      ...(typeof data.ref === 'string' ? { ref: data.ref } : {}),
    };
    const frontMatter = {
      pageKey: typeof data.pageKey === 'string' ? data.pageKey : folderKey,
      culture: culture ?? '',
      ...(typeof data.routeKey === 'string' ? { routeKey: data.routeKey } : {}),
      ...(typeof data.title === 'string' ? { title: data.title } : {}),
      ...(typeof data.sourceUrl === 'string' ? { sourceUrl: data.sourceUrl } : {}),
      _prov: stamp(sourceId, relative, flat),
    };
    const before = problems.length;
    requireValid('content-front-matter', relative, frontMatter, problems);
    if (frontMatter.pageKey !== folderKey) problems.push(`${relative}: pageKey "${frontMatter.pageKey}" does not match its folder "${folderKey}"`);
    if (`${frontMatter.culture}.md` !== fileName) problems.push(`${relative}: culture "${frontMatter.culture}" does not match the file name`);
    if (problems.length > before) continue;
    c.pages.push({ pageKey: frontMatter.pageKey, culture: frontMatter.culture, frontMatter, body: parsed.body });
  }
  const routePages = new Set(c.routes.map((r) => r.pageKey));
  for (const page of c.pages) if (c.routes.length > 0 && !routePages.has(page.pageKey)) c.warnings.push(`${pagePrefix}${page.pageKey}: no staged route has this pageKey (readiness R-02 checks it against the whole brief)`);

  // ---- content model and its documents
  if (has(BRIEF_PATHS.model)) {
    const data = await readStagedJson(dir, BRIEF_PATHS.model);
    const check = checkModel(data);
    for (const problem of check.schema) problems.push(`${BRIEF_PATHS.model}: ${problem}`);
    if (check.schema.length === 0) {
      c.model = { data, prov: stamp(sourceId, BRIEF_PATHS.model, undefined, 'medium') };
      if (check.rules.length > 0) c.warnings.push(`${BRIEF_PATHS.model} has ${check.rules.length} validator finding(s) (first: ${check.rules[0]}); readiness R-01 lists them, kfb model --verify-only judges it`);
    }
  }
  for (const relative of files.filter((f) => f.startsWith(`${BRIEF_PATHS.modelDocs}/`) && f.endsWith('.md'))) {
    c.files.push({ from: path.join(dir, ...relative.split('/')), to: relative });
  }
  if (has(BRIEF_PATHS.instructions)) c.files.push({ from: path.join(dir, ...BRIEF_PATHS.instructions.split('/')), to: BRIEF_PATHS.instructions });

  // ---- everything else is the agent's evidence, kept beside the source
  const used = new Set(c.files.map((f) => f.from));
  const known = [BRIEF_PATHS.routes, BRIEF_PATHS.navigation, BRIEF_PATHS.tokens, BRIEF_PATHS.archetypes, BRIEF_PATHS.assetManifest, BRIEF_PATHS.model];
  for (const relative of files) {
    const full = path.join(dir, ...relative.split('/'));
    if (used.has(full) || known.includes(relative as typeof known[number]) || relative.startsWith(pagePrefix)) continue;
    c.files.push({ from: full, to: `sources/${sourceId}/${relative}` });
  }

  if (problems.length > 0) {
    throw new BriefError(`the staged folder does not match the brief layout; nothing was imported. Fix these and run prepare again:\n  ${problems.slice(0, 30).join('\n  ')}${problems.length > 30 ? `\n  ... ${problems.length - 30} more` : ''}`);
  }

  // ---- what still needs another step
  // Only a folder that brings the site (routes or copy) asks for the model step; a folder of model documents or notes doesn't.
  if (!c.model && (c.routes.length > 0 || c.pages.length > 0)) c.followUps.push({ step: 'model', reason: 'the staged source has no content-model/model.json; kfb model proposes one from the brief' });
  const unreferenced = c.archetypes.filter((a) => a.status === 'missing').map((a) => a.id);
  if (unreferenced.length > 0) c.followUps.push({ step: 'references', reason: `archetype(s) without a design reference: ${unreferenced.join(', ')}` });
  c.detectedLanguages = [...new Set([...c.pages.map((p) => p.culture), ...c.routes.flatMap((r) => Object.keys(r.variants))])];
  c.counts = {
    routes: c.routes.length, menus: c.menus.length, pages: c.pages.length, archetypes: c.archetypes.length,
    references: c.archetypes.filter((a) => a.status !== 'missing').length, assets: c.assets?.entries.length ?? 0,
    tokens: c.tokens ? 1 : 0, model: c.model ? 1 : 0, ...(skipped ? { skipped } : {}),
  };
  const briefFiles = c.files.filter((f) => !f.to.startsWith(`sources/${sourceId}/`)).length;
  if (c.routes.length === 0 && c.pages.length === 0 && c.menus.length === 0 && c.archetypes.length === 0 && !c.tokens && !c.model && !c.assets && briefFiles === 0) {
    c.warnings.push(`${dir} holds nothing the brief takes (routes, menus, pages, tokens, archetypes, assets, model, model documents, instructions); it was kept as evidence only`);
  }
  return c;
}
