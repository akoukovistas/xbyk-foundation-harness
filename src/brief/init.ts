// kfb init: scaffolds an empty brief. Nothing has been detected yet, so - as in the POC when ingest found no second
// property and no extra language - there is nothing for the owner to decide about those; content rights always
// need the owner (R-08).
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { isAbsoluteUrl } from '../spec/validate.ts';
import { BRIEF_PATHS, BriefError, briefPath, isDirectory, writeJson } from './load.ts';
import type { ArchetypesFile, BriefManifest, NavigationFile, RoutesFile, Scope, SourcesFile } from './types.ts';

export const PREFIX_PATTERN = /^[A-Z][A-Za-z0-9]{1,20}$/;

export interface InitOptions {
  brand: string;
  prefix: string;
  sourceUrl?: string;
  primaryLanguage?: string;
}

export function slugOf(brand: string): string {
  const slug = brand.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 41);
  return slug || 'site';
}

export function emptyScope(): Scope {
  return {
    schemaVersion: 1,
    languages: { decision: 'none-detected', requested: [], detected: [], unrequested: [] },
    secondChannel: { decision: 'none', candidates: [], decidedBy: 'nothing-detected' },
    contentRights: { decision: 'unconfirmed' },
    placeholderPolicy: 'block',
    confirmations: [],
  };
}

export const INSTRUCTIONS_TEMPLATE = `# Custom instructions

Anything the builders must know that the design and the content model do not say. Plain prose applies to the
whole build; a \`## pack:<id>\` or \`## stage:<id>\` section applies to that feature pack or stage only.
`;

/** Creates the brief directory (which must not exist or be empty) and returns its manifest. */
export async function initBrief(dir: string, options: InitOptions): Promise<BriefManifest> {
  if (!options.brand?.trim()) throw new BriefError('--brand is required');
  if (!PREFIX_PATTERN.test(options.prefix ?? '')) throw new BriefError(`--prefix must be PascalCase, 2-21 letters or digits, starting with a capital (got '${options.prefix ?? ''}')`);
  if (options.sourceUrl !== undefined && !isAbsoluteUrl(options.sourceUrl)) throw new BriefError(`--source-url must be an absolute URL (got '${options.sourceUrl}')`);
  const root = path.resolve(dir);
  if (isDirectory(root) && (await readdir(root)).length > 0) throw new BriefError(`${root} is not empty; a brief starts in a new or empty folder`);
  await mkdir(root, { recursive: true });

  const manifest: BriefManifest = {
    schemaVersion: 1,
    kind: 'foundation-brief',
    project: {
      brand: options.brand.trim(),
      prefix: options.prefix,
      slug: slugOf(options.brand),
      ...(options.sourceUrl ? { sourceUrl: options.sourceUrl } : {}),
      primaryLanguage: options.primaryLanguage ?? 'en-US',
    },
    sources: [],
    sections: {
      scope: { status: 'present' },
      instructions: { status: 'present' },
      sitemap: { status: 'missing' },
      design: { status: 'missing' },
      content: { status: 'missing' },
      contentModel: { status: 'missing' },
      compiled: { status: 'missing' },
    },
    features: [],
  };
  const sources: SourcesFile = { schemaVersion: 1, sources: [] };
  const routes: RoutesFile = { schemaVersion: 1, routes: [] };
  const navigation: NavigationFile = { schemaVersion: 1, menus: [] };
  const archetypes: ArchetypesFile = { schemaVersion: 1, archetypes: [] };

  await writeJson(briefPath(root, BRIEF_PATHS.manifest), manifest);
  await writeJson(briefPath(root, BRIEF_PATHS.sources), sources);
  await writeJson(briefPath(root, BRIEF_PATHS.scope), emptyScope());
  await writeFile(briefPath(root, BRIEF_PATHS.instructions), INSTRUCTIONS_TEMPLATE, 'utf8');
  await writeJson(briefPath(root, BRIEF_PATHS.routes), routes);
  await writeJson(briefPath(root, BRIEF_PATHS.navigation), navigation);
  await writeJson(briefPath(root, BRIEF_PATHS.archetypes), archetypes);
  for (const folder of [BRIEF_PATHS.reference, BRIEF_PATHS.assets, BRIEF_PATHS.modelDocs, BRIEF_PATHS.pages, BRIEF_PATHS.features, 'readiness', BRIEF_PATHS.compiled]) {
    await mkdir(briefPath(root, folder), { recursive: true });
  }
  return manifest;
}
