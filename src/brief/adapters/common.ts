// What every prepare adapter shares: the shape of what an adapter contributes to a brief (merge.ts applies it), the
// provenance helper, the adapter version, and the rule that secrets are never read or copied.
import { readFile } from 'node:fs/promises';

import type {
  Archetype, AssetManifest, BriefRoute, ContentFrontMatter, NavigationFile, Prov, ProvMethod, Confidence, TokensFile,
} from '../types.ts';

export type FollowUpStep = 'model' | 'notes' | 'references' | 'review';

/**
 * Work a deterministic adapter could not do and an agentic step (kfb model, the notes normaliser, the reference
 * generator) or the owner must. Recorded on the source in sources/SOURCES.json; readiness reports it.
 */
export interface FollowUp {
  step: FollowUpStep;
  reason: string;
  refs?: string[];
  done?: boolean;
}

export interface PageContribution {
  pageKey: string;
  culture: string;
  frontMatter: ContentFrontMatter;
  body: string;
}

/** A file the adapter copies into the brief; `to` is brief-relative with '/' separators. */
export interface FileContribution {
  from: string;
  to: string;
  /** Text to write instead of copying `from` (e.g. a rewritten reference page). */
  text?: string;
}

/** Everything one source adds to a brief. Nothing is written until merge.ts applies it. */
export interface Contribution {
  kind: string;
  ref: string;
  mode?: string;
  project: { brand?: string; prefix?: string; sourceUrl?: string; primaryLanguage?: string };
  routes: BriefRoute[];
  menus: NavigationFile['menus'];
  pages: PageContribution[];
  tokens?: TokensFile;
  archetypes: Archetype[];
  assets?: { entries: AssetManifest['assets']; dropped: unknown[] };
  files: FileContribution[];
  /** A model that passed the schema and the ported validator rules: becomes content-model/model.json. */
  model?: { data: unknown; prov: Prov };
  /** Cultures the source serves besides the primary one (hreflang alternates, front matter). */
  detectedLanguages: string[];
  followUps: FollowUp[];
  /** Source-relative path -> sha256 of every source file the adapter read. */
  sourceFiles: Record<string, string>;
  counts: Record<string, number>;
  warnings: string[];
}

export function emptyContribution(kind: string, ref: string): Contribution {
  return {
    kind, ref, project: {}, routes: [], menus: [], pages: [], archetypes: [], files: [], detectedLanguages: [], followUps: [],
    sourceFiles: {}, counts: {}, warnings: [],
  };
}

export function makeProv(source: string, ref: string, confidence: Confidence = 'high', extra: Partial<Prov> = {}, method: ProvMethod = 'deterministic'): Prov {
  return { source, ref, method, confidence, ...extra };
}

let cachedVersion: string | undefined;
export async function packageVersion(): Promise<string> {
  if (cachedVersion) return cachedVersion;
  const raw = await readFile(new URL('../../../package.json', import.meta.url), 'utf8');
  cachedVersion = (JSON.parse(raw) as { version: string }).version;
  return cachedVersion;
}

export const CULTURE = /^[a-z]{2,3}(-[A-Z][a-z]{3})?(-[A-Z]{2})?$/;

/** A language tag as the brief writes it (`en-gb` -> `en-GB`), or undefined when it is not one. */
export function normaliseCulture(tag: string | undefined): string | undefined {
  if (!tag) return undefined;
  const parts = tag.trim().replace(/_/g, '-').split('-').filter(Boolean);
  if (parts.length === 0) return undefined;
  const out = [parts[0].toLowerCase()];
  for (const part of parts.slice(1)) out.push(part.length === 4 ? part[0].toUpperCase() + part.slice(1).toLowerCase() : part.toUpperCase());
  const culture = out.join('-');
  return CULTURE.test(culture) ? culture : undefined;
}

// ---------------------------------------------------------------------------------------------------- secrets ---

/**
 * Files no adapter reads or copies, wherever they sit: application settings (connection strings, the licence key),
 * the xbyk CLI's state, database backups and deployment packages, licence and key files, environment files.
 */
const SECRET_NAMES: RegExp[] = [
  /^appsettings(\..*)?\.json$/i,
  /\.(bak|bacpac|mdf|ldf|pfx|p12|pem|key|snk)$/i,
  /^deploymentpackage\.zip$/i,
  /^licen[cs]e(\..*)?\.(txt|key|lic|xml)$/i,
  /^.*\.licen[cs]e$/i,
  /^\.env(\..*)?$/i,
  /^secrets?\.json$/i,
  /^usersecrets?\.json$/i,
];
const SECRET_FOLDERS = new Set(['.xbyk', '.git', '.vs', 'node_modules', 'bin', 'obj']);

/** Whether a path (relative, '/' or '\' separated) must never be read or copied. */
export function isSecretPath(relative: string): boolean {
  const parts = relative.split(/[\\/]/).filter(Boolean);
  if (parts.some((part) => SECRET_FOLDERS.has(part.toLowerCase()))) return true;
  const name = parts[parts.length - 1] ?? '';
  return SECRET_NAMES.some((pattern) => pattern.test(name));
}

/** A free source id: `kind`, else `kind-2`, `kind-3`, ... */
export function allocateSourceId(kind: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  if (!used.has(kind)) return kind;
  for (let n = 2; ; n++) if (!used.has(`${kind}-${n}`)) return `${kind}-${n}`;
}

/** A route key from a URL path: `/` -> home, `/About Us/` -> about-us, `/blog/post-1` -> blog/post-1. */
export function routeKeyOfPath(pathname: string): string {
  const segments = pathname.split('/').filter(Boolean).map((segment) => {
    let decoded = segment;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      // keep the raw segment
    }
    return decoded.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\.(html?|aspx?|php)$/, '').replace(/[^a-z0-9_-]+/g, '-').replace(/^[-_]+|[-_]+$/g, '');
  }).filter(Boolean);
  return segments.length === 0 ? 'home' : segments.join('/');
}
