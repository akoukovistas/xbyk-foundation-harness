// Loads and validates a foundation brief (plan section 1; schemas/brief/v1/*). A brief is a directory; this module
// knows its layout, reads each section, validates it with Ajv 2020 (as src/packs/loader.ts does for packs) and
// computes the brief hash a readiness verdict is bound to.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { Ajv2020 } from 'ajv/dist/2020.js';

import { REPO_ROOT } from '../packs/loader.ts';
import { isAbsoluteUrl } from '../spec/validate.ts';
import { parseFrontMatter } from './frontmatter.ts';
import type {
  ArchetypesFile, AssetManifest, BriefManifest, ConflictsFile, ContentFrontMatter, FeatureSection, NavigationFile,
  RoutesFile, Scope, SourcesFile, TokensFile,
} from './types.ts';

export const BRIEF_SCHEMA_DIR = path.join(REPO_ROOT, 'schemas', 'brief', 'v1');
export const CONTENT_MODEL_SCHEMA = path.join(REPO_ROOT, 'schemas', 'content-model.v1.schema.json');

/** Where each part of a brief lives, relative to the brief directory, with '/' separators. */
export const BRIEF_PATHS = {
  manifest: 'brief.json',
  sources: 'sources/SOURCES.json',
  scope: 'scope/scope.json',
  instructions: 'scope/instructions.md',
  routes: 'sitemap/routes.json',
  navigation: 'sitemap/navigation.json',
  tokens: 'design/tokens.json',
  archetypes: 'design/archetypes.json',
  reference: 'design/reference',
  assets: 'design/assets',
  assetManifest: 'design/ASSET-MANIFEST.json',
  chrome: 'design/chrome.json',
  model: 'content-model/model.json',
  modelDocs: 'content-model/docs',
  pages: 'content/pages',
  locations: 'content/locations.json',
  features: 'features',
  readinessJson: 'readiness/READINESS.json',
  readinessMd: 'readiness/READINESS.md',
  conflicts: 'readiness/CONFLICTS.json',
  compiled: 'compiled',
  compiledStages: 'compiled/stages',
  compiledRecord: 'compiled/COMPILED.json',
} as const;

export function briefPath(dir: string, relative: string): string {
  return path.join(dir, ...relative.split('/'));
}

export class BriefError extends Error {}

export type SchemaKind =
  | 'brief' | 'sources' | 'scope' | 'routes' | 'navigation' | 'tokens' | 'archetypes' | 'content-front-matter'
  | 'asset-manifest' | 'feature' | 'conflicts' | 'readiness' | 'content-model';

const SCHEMA_FILES: Record<Exclude<SchemaKind, 'content-model'>, string> = {
  brief: 'brief.schema.json',
  sources: 'sources.schema.json',
  scope: 'scope.schema.json',
  routes: 'routes.schema.json',
  navigation: 'navigation.schema.json',
  tokens: 'tokens.schema.json',
  archetypes: 'archetypes.schema.json',
  'content-front-matter': 'content-front-matter.schema.json',
  'asset-manifest': 'asset-manifest.schema.json',
  feature: 'feature.schema.json',
  conflicts: 'conflicts.schema.json',
  readiness: 'readiness.schema.json',
};

type Validate = (data: unknown) => string[];
let validators: Map<SchemaKind, Validate> | undefined;

function getValidators(): Map<SchemaKind, Validate> {
  if (validators) return validators;
  const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, allowUnionTypes: true });
  ajv.addFormat('uri', isAbsoluteUrl);
  const read = (file: string) => JSON.parse(readFileSync(file, 'utf8')) as { $id: string };
  ajv.addSchema(read(path.join(BRIEF_SCHEMA_DIR, 'provenance.schema.json')));
  const wrap = (validate: ReturnType<typeof ajv.compile>): Validate => (data) =>
    validate(data) ? [] : (validate.errors ?? []).map((e) => `${e.instancePath || '/'} ${e.message}`);
  validators = new Map();
  for (const [kind, file] of Object.entries(SCHEMA_FILES)) validators.set(kind as SchemaKind, wrap(ajv.compile(read(path.join(BRIEF_SCHEMA_DIR, file)))));
  validators.set('content-model', wrap(ajv.compile(read(CONTENT_MODEL_SCHEMA))));
  return validators;
}

/** Schema problems of one document, as `<pointer> <message>` lines; empty when valid. */
export function validateBriefDocument(kind: SchemaKind, data: unknown): string[] {
  return getValidators().get(kind)!(data);
}

// ------------------------------------------------------------------------------------------------- io helpers ---

export async function readJson<T>(file: string): Promise<T> {
  return JSON.parse((await readFile(file, 'utf8')).replace(/^﻿/, '')) as T;
}

export async function writeJson(file: string, data: unknown): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

export function isFile(file: string): boolean {
  return existsSync(file) && statSync(file).isFile();
}

export function isDirectory(dir: string): boolean {
  return existsSync(dir) && statSync(dir).isDirectory();
}

/** Every file under dir, as '/'-separated paths relative to dir, sorted. Missing dir: empty. */
export async function listFilesRecursive(dir: string): Promise<string[]> {
  if (!isDirectory(dir)) return [];
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
    .sort();
}

// ---------------------------------------------------------------------------------------------------- hashing ---

/** sha256 of a file; text (no NUL in the first 8000 bytes) is hashed with CRLF as LF so Windows and macOS agree. */
export function hashBytes(bytes: Buffer): string {
  const isBinary = bytes.subarray(0, 8000).includes(0);
  const normalised = isBinary ? bytes : Buffer.from(bytes.toString('utf8').replace(/\r\n/g, '\n'), 'utf8');
  return createHash('sha256').update(normalised).digest('hex');
}

export async function hashFile(file: string): Promise<string> {
  return hashBytes(await readFile(file));
}

const IGNORED_NAMES = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini']);

/**
 * The hash a readiness verdict is bound to: every file of the brief except readiness/ (the verdict itself), the
 * `readiness` block of brief.json, and compiled/ - unless the brief is precompiled, when compiled/ IS the input the
 * build reads (compiled/COMPILED.json, the compile record, is still left out). Any other edit makes a verdict stale.
 */
export async function computeBriefHash(dir: string): Promise<string> {
  const manifest = await readJson<BriefManifest>(briefPath(dir, BRIEF_PATHS.manifest));
  const precompiled = Boolean(manifest.precompiled);
  const lines: string[] = [];
  for (const relative of await listFilesRecursive(dir)) {
    if (IGNORED_NAMES.has(relative.split('/').pop()!)) continue;
    if (relative.startsWith('readiness/') && relative !== BRIEF_PATHS.conflicts) continue;
    if (relative.startsWith('compiled/') && (!precompiled || relative === BRIEF_PATHS.compiledRecord)) continue;
    let digest: string;
    if (relative === BRIEF_PATHS.manifest) {
      const { readiness: _ignored, ...rest } = manifest;
      digest = createHash('sha256').update(JSON.stringify(rest)).digest('hex');
    } else {
      digest = await hashFile(briefPath(dir, relative));
    }
    lines.push(`${relative}\u0000${digest}\n`);
  }
  return createHash('sha256').update(lines.join('')).digest('hex');
}

// ---------------------------------------------------------------------------------------------------- loading ---

export interface BriefProblem {
  file: string;
  message: string;
}

export interface ContentPage {
  /** Relative to content/pages/, e.g. home/en-US.md */
  relative: string;
  pageKey: string;
  culture: string;
  frontMatter: ContentFrontMatter | null;
  body: string;
}

export interface LoadedBrief {
  dir: string;
  manifest: BriefManifest;
  scope?: Scope;
  sources?: SourcesFile;
  routes?: RoutesFile;
  navigation?: NavigationFile;
  tokens?: TokensFile;
  archetypes?: ArchetypesFile;
  assetManifest?: AssetManifest;
  conflicts?: ConflictsFile;
  model?: unknown;
  features: { id: string; file: string; data?: FeatureSection }[];
  pages: ContentPage[];
  /** Unreadable JSON, schema violations and malformed front matter (readiness check R-01). */
  problems: BriefProblem[];
}

async function loadOptional<T>(dir: string, relative: string, kind: SchemaKind, problems: BriefProblem[]): Promise<T | undefined> {
  const file = briefPath(dir, relative);
  if (!isFile(file)) return undefined;
  let data: T;
  try {
    data = await readJson<T>(file);
  } catch (error) {
    problems.push({ file: relative, message: `not readable JSON: ${(error as Error).message}` });
    return undefined;
  }
  for (const message of validateBriefDocument(kind, data)) problems.push({ file: relative, message });
  return data;
}

/** Reads a brief. Throws BriefError only when brief.json itself is missing or unreadable. */
export async function loadBrief(dir: string): Promise<LoadedBrief> {
  const root = path.resolve(dir);
  const manifestFile = briefPath(root, BRIEF_PATHS.manifest);
  if (!isFile(manifestFile)) throw new BriefError(`not a brief: ${manifestFile} is missing (kfb init or kfb prepare creates one)`);
  let manifest: BriefManifest;
  try {
    manifest = await readJson<BriefManifest>(manifestFile);
  } catch (error) {
    throw new BriefError(`${manifestFile} is not readable JSON: ${(error as Error).message}`);
  }
  const problems: BriefProblem[] = validateBriefDocument('brief', manifest).map((message) => ({ file: BRIEF_PATHS.manifest, message }));
  const brief: LoadedBrief = {
    dir: root,
    manifest,
    scope: await loadOptional<Scope>(root, BRIEF_PATHS.scope, 'scope', problems),
    sources: await loadOptional<SourcesFile>(root, BRIEF_PATHS.sources, 'sources', problems),
    routes: await loadOptional<RoutesFile>(root, BRIEF_PATHS.routes, 'routes', problems),
    navigation: await loadOptional<NavigationFile>(root, BRIEF_PATHS.navigation, 'navigation', problems),
    tokens: await loadOptional<TokensFile>(root, BRIEF_PATHS.tokens, 'tokens', problems),
    archetypes: await loadOptional<ArchetypesFile>(root, BRIEF_PATHS.archetypes, 'archetypes', problems),
    assetManifest: await loadOptional<AssetManifest>(root, BRIEF_PATHS.assetManifest, 'asset-manifest', problems),
    conflicts: await loadOptional<ConflictsFile>(root, BRIEF_PATHS.conflicts, 'conflicts', problems),
    model: await loadOptional<unknown>(root, BRIEF_PATHS.model, 'content-model', problems),
    features: [],
    pages: [],
    problems,
  };
  if (!brief.scope) problems.push({ file: BRIEF_PATHS.scope, message: 'missing: every brief has a scope (kfb init writes one)' });

  for (const feature of manifest.features ?? []) {
    const relative = `${BRIEF_PATHS.features}/${feature.id}/pack.json`;
    brief.features.push({ id: feature.id, file: relative, data: await loadOptional<FeatureSection>(root, relative, 'feature', problems) });
  }

  const pagesDir = briefPath(root, BRIEF_PATHS.pages);
  for (const relative of await listFilesRecursive(pagesDir)) {
    if (!relative.endsWith('.md')) continue;
    const parts = relative.split('/');
    const where = `${BRIEF_PATHS.pages}/${relative}`;
    if (parts.length !== 2) {
      problems.push({ file: where, message: 'content pages live at content/pages/<pageKey>/<culture>.md' });
      continue;
    }
    const parsed = parseFrontMatter(await readFile(path.join(pagesDir, ...parts), 'utf8'));
    if (parsed.error || !parsed.data) problems.push({ file: where, message: parsed.error ?? 'no front matter' });
    else for (const message of validateBriefDocument('content-front-matter', parsed.data)) problems.push({ file: where, message });
    const frontMatter = parsed.data as ContentFrontMatter | null;
    const culture = parts[1].replace(/\.md$/, '');
    if (frontMatter && (frontMatter.pageKey !== parts[0] || frontMatter.culture !== culture)) {
      problems.push({ file: where, message: `front matter says ${frontMatter.pageKey}/${frontMatter.culture}, the path says ${parts[0]}/${culture}` });
    }
    brief.pages.push({ relative, pageKey: parts[0], culture, frontMatter, body: parsed.body });
  }
  return brief;
}

/** The routeKey as a content folder name: '/' becomes '--'. */
export function pageKeyOf(routeKey: string): string {
  return routeKey.replace(/\//g, '--');
}
