// Readiness of compiled stage specs (a precompiled brief, and later the output of kfb compile).
//
// Ported from the POC's preflight, ingest/scripts/check-build-resources.mjs and ingest/scripts/lib/checks.mjs
// (Kentico/xbyk-foundation-poc @ 2e335ae). Not a verbatim copy: the checks are TypeScript here and report readiness
// findings, but the rules, thresholds and wording are the POC's, so a run its preflight passed passes here. Left
// out: the prompt symmetry lint (the harness renders prompts later and checks them itself) and the POC's own
// schema validator (validateStageSpec uses Ajv against the same schema file).
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

import { validateStageSpec, type StageSpec } from '../../spec/validate.ts';
import { isFile, listFilesRecursive } from '../load.ts';

export type PocSeverity = 'blocker' | 'minor';

export interface PocFinding {
  requirement: string;
  severity: PocSeverity;
  evidence: string;
}

export interface PocCheck {
  id: string;
  findings: PocFinding[];
  notes: string[];
}

function makeCheck(id: string): PocCheck {
  return { id, findings: [], notes: [] };
}

function fail(check: PocCheck, requirement: string, evidence: string, severity: PocSeverity = 'blocker'): void {
  check.findings.push({ requirement, severity, evidence });
}

function warn(check: PocCheck, requirement: string, evidence: string): void {
  fail(check, requirement, evidence, 'minor');
}

// ------------------------------------------------------------------------------------- exemplar contamination ---

/** Strings that only exist because the benchmark exemplar exists (POC lib/checks.mjs EXEMPLAR_STRINGS). */
export const EXEMPLAR_STRINGS = [
  'AMC', 'Averon', 'averonmotor', 'Manrope', 'Aurora EV', 'Zenith EV', 'Vega EV', 'Verge HX',
  'Solstice HX', 'BladeCore', 'SuperHX', 'e-Frame', 'Anna Kovač', 'Anna Kovac', 'Aiko Tanaka',
  'Haruto Sato', 'Marta Reyes', 'Lin Wei', 'Chen Hao', 'horizon series', 'meridian series',
  '#B63A16', '#8C2D11', '#F2A83A', '#14243A', '#E7EAF0', '#F6F7F9', 'copper-press',
  'Star-bound', 'Starbound', 'starbound',
];

/** Exemplar strings that are ordinary English and only count in code-name shape. */
const EXEMPLAR_WORD_BOUNDARY = new Set(['AMC', 'Averon', 'Manrope', 'horizon series', 'meridian series']);

export function isExemplarItself(context: { brand?: string; prefix?: string }): boolean {
  return String(context.prefix ?? '') === 'AMC' || /averon/i.test(String(context.brand ?? ''));
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function findContamination(text: string, context: { brand?: string; prefix?: string }): { needle: string; count: number }[] {
  if (isExemplarItself(context)) return [];
  const brand = (context.brand ?? '').toLowerCase();
  const prefix = (context.prefix ?? '').toLowerCase();
  const hits: { needle: string; count: number }[] = [];
  for (const needle of EXEMPLAR_STRINGS) {
    const lower = needle.toLowerCase();
    if (brand !== '' && (brand.includes(lower) || lower.includes(brand))) continue;
    if (prefix !== '' && lower === prefix) continue;
    const pattern = EXEMPLAR_WORD_BOUNDARY.has(needle) ? new RegExp(`\\b${escapeRegExp(needle)}\\b`, 'g') : new RegExp(escapeRegExp(needle), 'gi');
    const count = [...text.matchAll(pattern)].length;
    if (count > 0) hits.push({ needle, count });
  }
  return hits;
}

// --------------------------------------------------------------------------------------------------- checks ---

export function checkSchema(spec: unknown): PocCheck {
  const check = makeCheck('schema');
  const { errors } = validateStageSpec(spec);
  for (const error of errors.slice(0, 40)) fail(check, 'stage-spec.json matches the schema', error);
  if (errors.length > 40) check.notes.push(`${errors.length - 40} further schema error(s) not listed`);
  return check;
}

/** The semantics BUILD-RESOURCES-CONTRACT.md section 2 states and the schema cannot express. */
export function checkRouteSemantics(spec: StageSpec): PocCheck {
  const check = makeCheck('routes');
  const routes = spec.routes ?? [];
  const keys = new Map<string, string>();
  const byKey = new Map<string, StageSpec['routes'][number]>();
  for (const route of routes) {
    const pair = `${route.channel}\u0000${route.routeKey}`;
    if (keys.has(pair)) {
      fail(check, 'routeKey is unique per channel', `"${route.routeKey}" appears twice on channel ${route.channel} (${keys.get(pair)} and ${route.pageType}). SEORouteKey is the join every later stage uses.`);
    }
    keys.set(pair, route.pageType);
    const twin = byKey.get(route.routeKey);
    if (twin !== undefined && (twin.archetype !== route.archetype || twin.pageType !== route.pageType)) {
      fail(check, 'a route key means the same page on every channel', `"${route.routeKey}" is ${twin.pageType}/${twin.archetype} on ${twin.channel} and ${route.pageType}/${route.archetype} on ${route.channel}.`);
    }
    if (twin === undefined) byKey.set(route.routeKey, route);
  }
  const channelCodes = new Set((spec.channels ?? []).map((channel) => channel.codeName));
  const languageSet = new Set((spec.languages ?? []).map((language) => language.culture));
  for (const route of routes) {
    if (!channelCodes.has(route.channel)) {
      fail(check, 'every route names a declared channel', `route "${route.routeKey}" is on channel "${route.channel}", which is not in channels[] (${[...channelCodes].join(', ') || 'none'})`);
    }
    if (route.parentRouteKey !== null && route.parentRouteKey !== undefined && !keys.has(`${route.channel}\u0000${route.parentRouteKey}`)) {
      fail(check, 'parentRouteKey resolves to a route in this stage', `route "${route.routeKey}" on ${route.channel} claims parent "${route.parentRouteKey}", which does not exist on that channel.`);
    }
    for (const culture of Object.keys(route.variants ?? {})) {
      if (!languageSet.has(culture)) fail(check, 'variant cultures are declared in languages[]', `route "${route.routeKey}" has a "${culture}" variant but languages[] holds ${[...languageSet].join(', ')}`);
    }
    const primaryVariant = route.variants?.[spec.primaryLanguage];
    if (primaryVariant === undefined) {
      fail(check, 'every route has a variant in the primary language', `route "${route.routeKey}" has no ${spec.primaryLanguage} variant`);
    } else if (primaryVariant.path !== '/' && spec.primaryLanguage !== undefined && primaryVariant.path.startsWith(`/${spec.primaryLanguage.split('-')[0]}/`)) {
      fail(check, 'the primary language carries no URL path prefix', `route "${route.routeKey}" serves the primary language at "${primaryVariant.path}".`);
    }
    if (route.container === true && route.inSitemap === true) {
      warn(check, 'a container is excluded from the sitemap', `route "${route.routeKey}" is a container but inSitemap is true.`);
    }
  }
  const seenPaths = new Map<string, string>();
  for (const route of routes) {
    for (const [culture, variant] of Object.entries(route.variants ?? {})) {
      const key = `${route.channel}\u0000${culture}\u0000${variant.path}`;
      if (seenPaths.has(key)) fail(check, 'one URL per channel and language', `"${variant.path}" is claimed by both "${seenPaths.get(key)}" and "${route.routeKey}" on ${route.channel}/${culture}`);
      seenPaths.set(key, route.routeKey);
    }
  }
  // The smoke gate requires every page of a channel and language to have its own <title>; a spec that gives two
  // routes one title cannot pass it (Kentico/xbyk-foundation-poc#17: "Countysite | Search" and two more cut to "Countysite").
  const seenTitles = new Map<string, string>();
  for (const route of routes) {
    if (route.container === true) continue;
    for (const [culture, variant] of Object.entries(route.variants ?? {})) {
      const title = typeof variant.title === 'string' ? variant.title.trim() : '';
      if (!title) continue;
      const key = `${route.channel}\u0000${culture}\u0000${title}`;
      if (seenTitles.has(key)) {
        fail(check, 'one title per page in a channel and language', `"${seenTitles.get(key)}" and "${route.routeKey}" on ${route.channel}/${culture} are both titled "${title}"; the smoke gate rejects a shared <title>. Use the design's full page title.`);
      } else {
        seenTitles.set(key, route.routeKey);
      }
    }
  }
  // Xperience builds a page's URL from its parent's, so a child path that does not continue its parent's cannot be
  // produced (Kentico/xbyk-foundation-poc#16: a nav href's casing, /Visit-Countysite/..., under /visit-countysite).
  for (const route of routes) {
    if (route.parentRouteKey === null || route.parentRouteKey === undefined) continue;
    const parent = routes.find((candidate) => candidate.channel === route.channel && candidate.routeKey === route.parentRouteKey);
    if (!parent) continue;
    for (const [culture, variant] of Object.entries(route.variants ?? {})) {
      const parentPath = parent.variants?.[culture]?.path;
      if (typeof parentPath !== 'string' || typeof variant.path !== 'string' || parentPath === '/') continue;
      const prefix = `${parentPath.replace(/\/+$/, '')}/`;
      if (variant.path.startsWith(prefix)) continue;
      if (variant.path.toLowerCase().startsWith(prefix.toLowerCase())) {
        fail(check, 'a child path continues its parent\'s path', `route "${route.routeKey}" on ${route.channel}/${culture} is "${variant.path}" but its parent "${parent.routeKey}" is "${parentPath}": they differ only in case, and Xperience derives the child's URL from the parent's. Use the parent's casing (the canonical URL's).`);
      } else {
        warn(check, 'a child path continues its parent\'s path', `route "${route.routeKey}" on ${route.channel}/${culture} is "${variant.path}", which does not start with its parent "${parent.routeKey}" path "${parentPath}"; Xperience derives a child's URL from its parent's.`);
      }
    }
  }
  const primaries =(spec.languages ?? []).filter((language) => language.isPrimary === true);
  if (primaries.length !== 1) fail(check, 'exactly one language is primary', `languages[] marks ${primaries.length} as primary`);
  else if (primaries[0].culture !== spec.primaryLanguage) fail(check, 'primaryLanguage matches the language marked primary', `primaryLanguage is "${spec.primaryLanguage}" but languages[] marks "${primaries[0].culture}"`);
  return check;
}

/** `expected` is what the ci-xml gate asserts, so it must agree with `routes` before a run starts. */
export function checkExpectedCounts(spec: StageSpec): PocCheck {
  const check = makeCheck('expected');
  const routes = spec.routes ?? [];
  for (const [channel, expected] of Object.entries(spec.expected?.pageItemsPerChannel ?? {})) {
    const actual = routes.filter((route) => route.channel === channel).length;
    if (actual !== expected) fail(check, 'expected.pageItemsPerChannel equals the route count', `channel ${channel}: expected ${expected} page items, routes[] holds ${actual}.`);
  }
  // The POC splits these keys on ':' (amc-02 writes 'AMCWeb:en-US'); demo-3page writes 'NorthwindWeb|en-US', so both are read.
  for (const [key, expected] of Object.entries(spec.expected?.routesPerChannelLanguage ?? {})) {
    const [channel, culture] = key.split(/[:|]/);
    const actual = routes.filter((route) => route.channel === channel && route.variants?.[culture] !== undefined).length;
    if (actual !== expected) fail(check, 'expected.routesPerChannelLanguage equals the variant count', `${key}: expected ${expected}, routes[] holds ${actual}`);
  }
  const declared = new Set((spec.contentTypes ?? []).map((type) => type.codeName));
  for (const codeName of spec.expected?.contentTypeCodeNames ?? []) {
    if (!declared.has(codeName)) fail(check, 'every expected content type is declared', `expected.contentTypeCodeNames names "${codeName}", which is not in contentTypes[]`);
  }
  for (const codeName of spec.expected?.taxonomyCodeNames ?? []) {
    if (!(spec.taxonomies ?? []).some((taxonomy) => taxonomy.codeName === codeName)) fail(check, 'every expected taxonomy is declared', `expected.taxonomyCodeNames names "${codeName}", which is not in taxonomies[]`);
  }
  const pageTypes = new Set((spec.contentTypes ?? []).filter((type) => type.kind === 'page').map((type) => type.codeName));
  if (pageTypes.size > 0) {
    for (const route of routes) {
      if (!pageTypes.has(route.pageType)) fail(check, 'every route uses a declared page type', `route "${route.routeKey}" uses "${route.pageType}", which is not a contentTypes[] entry with kind "page"`);
    }
  }
  return check;
}

const NUMBER_WORDS = /\b(no|none|every|each|all|only|exactly|zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|first|second|third|fourth|both|neither|unique|identical|per)\b/i;

/** Whether an acceptance check names something countable or addressable (POC isVerifiable). */
export function isVerifiable(item: { text?: string; gate?: string }): boolean {
  const text = item.text ?? '';
  if (item.gate === 'judge' || item.gate === 'runtime-judge') return text.length >= 40;
  return /\d/.test(text) || NUMBER_WORDS.test(text) || /`[^`]+`/.test(text) || /\b[A-Z][A-Za-z0-9]*\.[A-Z][A-Za-z0-9]*\b/.test(text)
    || /\b[a-z]+[A-Z][A-Za-z0-9]*\b/.test(text) || /\/[a-z0-9-]+/.test(text);
}

export function checkAcceptanceShape(spec: StageSpec, minimum = 10): PocCheck {
  const check = makeCheck('acceptance');
  const acceptance = spec.acceptance ?? [];
  if (acceptance.length < minimum) fail(check, `at least ${minimum} acceptance checks`, `the spec declares ${acceptance.length}. Fewer than ${minimum} means the stage is graded on impressions rather than on checks.`);
  const ids = new Set<string>();
  const pattern = new RegExp(`^A-${spec.stageNumber}-\\d{2}$`);
  for (const item of acceptance) {
    if (ids.has(item.id)) fail(check, 'acceptance ids are unique', `"${item.id}" appears twice; the judge must report each id exactly once`);
    ids.add(item.id);
    if (!pattern.test(item.id ?? '')) fail(check, 'acceptance ids carry their stage number', `"${item.id}" does not match A-${spec.stageNumber}-NN`);
    if (!isVerifiable(item)) fail(check, 'every acceptance check names a number, a quantity, a code name or a route', `${item.id}: "${item.text}" cannot be checked - nothing in it can be counted or looked up.`, 'minor');
  }
  const judged = acceptance.filter((item) => item.gate === 'judge' || item.gate === 'runtime-judge');
  if (judged.length === 0) warn(check, 'at least one acceptance check is judge-graded', 'no acceptance item has gate "judge" or "runtime-judge"');
  if (judged.length > acceptance.length / 2) warn(check, 'most acceptance checks are deterministic', `${judged.length} of ${acceptance.length} items are judge-graded`);
  return check;
}

export async function checkDocuments(spec: StageSpec, resourcesDir: string, cap = 1200): Promise<PocCheck> {
  const check = makeCheck('documents');
  const docs = spec.contentModelDocs ?? [];
  let total = 0;
  for (const doc of docs) {
    const file = path.join(resourcesDir, 'content_model', doc);
    if (!isFile(file)) {
      fail(check, 'every document the spec names exists', `contentModelDocs names "${doc}" but content_model/${doc} is missing. The builder is pointed at it and the judge is given it.`);
      continue;
    }
    total += (await readFile(file, 'utf8')).split(/\r?\n/).length;
  }
  if (docs.length === 0) warn(check, 'the stage names at least one content-model document', 'contentModelDocs is empty; the builder has no structural brief');
  if (total > cap) fail(check, `the named document set is at most ${cap} lines`, `${docs.length} document(s) total ${total} lines. The judge inlines all of them.`);
  check.notes.push(`${docs.length} document(s), ${total} line(s) of ${cap}`);
  const present = (await listFilesRecursive(path.join(resourcesDir, 'content_model'))).filter((file) => file.endsWith('.md'));
  const orphans = present.filter((file) => !docs.includes(file));
  if (orphans.length > 0) warn(check, 'every document on disk is named by the spec', `${orphans.join(', ')} sit in content_model/ but contentModelDocs does not name them, so nobody reads them and nobody grades them`);
  return check;
}

/** A design page or stylesheet pointing at an asset that is not in the mirror, in html files under designDir. */
export async function danglingAssetReferences(htmlDir: string, assetsDir: string, keptFiles: Set<string>): Promise<{ page: string; asset: string }[]> {
  const out: { page: string; asset: string }[] = [];
  for (const page of (await listFilesRecursive(htmlDir)).filter((file) => file.endsWith('.html'))) {
    const html = await readFile(path.join(htmlDir, ...page.split('/')), 'utf8');
    for (const match of html.matchAll(/(?:src|href|poster|srcset)="([^"]*assets\/[^"]*)"/g)) {
      for (const candidate of match[1].split(',').map((part) => part.trim().split(/\s+/)[0])) {
        const relative = candidate.split('?')[0].replace(/^(\.\.\/)+/, '').replace(/^assets\//, '');
        if (relative === '' || relative.startsWith('placeholders/') || /^[a-z]+:/i.test(candidate)) continue;
        if (keptFiles.has(relative) || isFile(path.join(assetsDir, ...relative.split('/')))) continue;
        // A file the page reaches by its own relative path (an asset kept beside the reference page) is not missing.
        const besidePage = path.resolve(path.join(htmlDir, ...path.posix.dirname(page).split('/')), ...candidate.split('?')[0].split('#')[0].split('/'));
        if (!candidate.startsWith('/') && isFile(besidePage)) continue;
        out.push({ page, asset: relative });
      }
    }
  }
  return out;
}

export async function checkDesignReferences(spec: StageSpec, resourcesDir: string): Promise<PocCheck> {
  const check = makeCheck('design');
  const designDir = path.join(resourcesDir, 'html_design');
  if ((spec.designFiles ?? []).length > 8) fail(check, 'at most eight archetype representatives', `designFiles names ${spec.designFiles.length}; the prompt names only these`);
  for (const entry of spec.designFiles ?? []) {
    if (!isFile(path.join(designDir, entry.file))) fail(check, 'every designFiles entry exists', `designFiles names "${entry.file}" (archetype ${entry.archetype}) but html_design/${entry.file} is missing`);
  }
  for (const route of spec.routes ?? []) {
    for (const [culture, variant] of Object.entries(route.variants ?? {})) {
      if (variant.designFile !== undefined && !isFile(path.join(designDir, variant.designFile))) {
        fail(check, 'every route variant design file exists', `route "${route.routeKey}" (${culture}) points at "${variant.designFile}", which is missing`);
      }
    }
  }
  if (!isFile(path.join(designDir, 'DESIGN-TOKENS.json'))) {
    warn(check, 'DESIGN-TOKENS.json travels with the design', 'html_design/DESIGN-TOKENS.json is missing; the design gate\'s token bar has nothing to compare against and will skip');
  }
  const manifestFile = path.join(designDir, 'ASSET-MANIFEST.json');
  if (!isFile(manifestFile)) {
    warn(check, 'ASSET-MANIFEST.json is present', 'html_design/ASSET-MANIFEST.json is missing, so a dropped asset cannot be detected');
    return check;
  }
  let manifest: { assets?: { file: string }[]; dropped?: unknown[] };
  try {
    manifest = JSON.parse((await readFile(manifestFile, 'utf8')).replace(/^﻿/, ''));
  } catch (error) {
    fail(check, 'ASSET-MANIFEST.json is readable', (error as Error).message);
    return check;
  }
  const kept = new Set((manifest.assets ?? []).map((asset) => asset.file));
  const dropped = (manifest.dropped ?? []).length;
  for (const { page, asset } of await danglingAssetReferences(path.join(designDir, 'design'), path.join(designDir, 'assets'), kept)) {
    fail(check, 'no design page references an asset that is not in the mirror', `design/${page} references assets/${asset}, which is neither in ASSET-MANIFEST.json nor on disk${dropped > 0 ? ` (${dropped} asset(s) were dropped)` : ''}`);
  }
  return check;
}

export async function checkContentSource(spec: StageSpec, resourcesDir: string): Promise<PocCheck> {
  const check = makeCheck('content-source');
  const dirName = spec.contentSource?.dir ?? 'content_source';
  const dir = path.join(resourcesDir, dirName);
  const files = (await listFilesRecursive(dir)).filter((file) => file.endsWith('.md'));
  const declared = spec.contentSource?.pageCount;
  if (declared !== undefined && declared !== files.length) fail(check, 'contentSource.pageCount matches the files on disk', `the spec claims ${declared} file(s); ${dirName}/ holds ${files.length}`);
  for (const route of spec.routes ?? []) {
    for (const [culture, variant] of Object.entries(route.variants ?? {})) {
      if (variant.contentSource !== undefined && !isFile(path.join(dir, ...variant.contentSource.split('/')))) {
        fail(check, 'every contentSource reference resolves', `route "${route.routeKey}" (${culture}) binds copy to "${variant.contentSource}", which is missing from ${dirName}/`);
      }
    }
  }
  return check;
}

export async function checkContamination(spec: StageSpec, resourcesDir: string): Promise<PocCheck> {
  const check = makeCheck('contamination');
  const context = { brand: spec.brand, prefix: spec.prefix };
  if (isExemplarItself(context)) {
    check.notes.push(`this specification IS the exemplar (prefix ${spec.prefix}), so its own strings are not contamination`);
    return check;
  }
  // A string the customer's own inputs carry is theirs, not the exemplar's: a site set in Manrope may name Manrope.
  const own = await evidenceNeedles(resourcesDir, context);
  if (own.size > 0) check.notes.push(`not counted, since the stage's own design or copy has them: ${[...own].join(', ')}`);
  const targets = [{ label: 'stage-spec.json', text: JSON.stringify(spec, undefined, 1) }];
  for (const doc of spec.contentModelDocs ?? []) {
    const file = path.join(resourcesDir, 'content_model', doc);
    if (isFile(file)) targets.push({ label: `content_model/${doc}`, text: await readFile(file, 'utf8') });
  }
  for (const target of targets) {
    for (const hit of findContamination(target.text, context).filter((h) => !own.has(h.needle))) {
      fail(check, 'the specification describes the customer, not the example', `${target.label} contains "${hit.needle}" ${hit.count} time(s); a spec carrying the exemplar's strings copied it.`);
    }
  }
  return check;
}

/** The exemplar strings the stage's own inputs (its captured design and its page copy) contain. */
export async function evidenceNeedles(resourcesDir: string, context: { brand?: string; prefix?: string }): Promise<Set<string>> {
  const found = new Set<string>();
  if (isExemplarItself(context)) return found;
  for (const folder of ['html_design', 'content_source']) {
    const root = path.join(resourcesDir, folder);
    let files: string[];
    try {
      files = (await readdir(root, { recursive: true })).map(String).filter((f) => /\.(html?|css|md|json)$/i.test(f));
    } catch {
      continue;
    }
    for (const file of files) {
      const text = await readFile(path.join(root, file), 'utf8').catch(() => '');
      // Generated names wrap the string in _ or - (Next.js: __Manrope_d2dc74, font-manrope): those count as separators.
      for (const needle of EXEMPLAR_STRINGS) {
        if (!found.has(needle) && new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(needle)}(?![A-Za-z0-9])`, 'i').test(text)) found.add(needle);
      }
    }
  }
  return found;
}

/** Every ported check over one stage folder (stage-spec.json + build_resources/), in the POC's order. */
export async function checkStageFolder(stageDir: string, spec: StageSpec): Promise<PocCheck[]> {
  const resources = path.join(stageDir, 'build_resources');
  const checks = [checkSchema(spec)];
  // The semantic checks assume the schema's shape; on a spec that is not even an object they would only add noise.
  if (spec && typeof spec === 'object') {
    checks.push(checkRouteSemantics(spec), checkExpectedCounts(spec), checkAcceptanceShape(spec));
    checks.push(await checkDocuments(spec, resources), await checkDesignReferences(spec, resources), await checkContentSource(spec, resources), await checkContamination(spec, resources));
  }
  return checks;
}
