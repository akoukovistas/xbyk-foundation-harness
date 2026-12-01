// kfb prepare: the source-kind dispatch (plan section 2). Each `--source <kind>:<path>` is read by its adapter;
// poc-run writes its brief itself (it is imported first and alone), every other adapter returns a Contribution that
// merge.ts applies, so several sources merge into one brief with every disagreement recorded in
// readiness/CONFLICTS.json. Sources are applied in the order given.
import path from 'node:path';

import { BRIEF_PATHS, BriefError, briefPath, isFile, readJson } from '../load.ts';
import type { SourcesFile } from '../types.ts';
import { allocateSourceId, type Contribution, type FollowUp } from './common.ts';
import { contentModelContribution } from './content-model.ts';
import { crawlContribution } from './crawl.ts';
import { ingestContribution } from './ingest.ts';
import { markdownContribution } from './markdown.ts';
import { applyContribution, retractSource } from './merge.ts';
import { prepareFromPocRun, type PrepareMode } from './poc-run.ts';
import { stagedContribution } from './staged.ts';

export type { PrepareMode } from './poc-run.ts';

export const SOURCE_KINDS = {
  'poc-run': 'a run folder of the original PowerShell foundation POC (runs/<id>/); --mode passthrough (default) or decompose',
  'content-model': 'a content model JSON file (schemas/content-model.v1.schema.json)',
  markdown: 'a folder of Markdown pages with front matter (pageKey/routeKey/path, culture, archetype, parent, navOrder, title)',
  crawl: 'a crawl of an existing site in the documented format (docs/CRAWL-FORMAT.md): crawl.json, archive/, assets/, optional content-model.md',
  ingest: 'an existing project ingested by kfb ingest (scan with its database, run, capture): its rendered slice and source model',
  staged: 'a folder an agent wrote in the brief layout after discovering a source (Figma, any codebase, notes): STAGED.json, sitemap/, design/, content/, content-model/ (docs/STAGING.md)',
} as const;

export type SourceKind = keyof typeof SOURCE_KINDS;

export interface PrepareOptions {
  /** `<kind>:<path>`. */
  source: string;
  /** poc-run only. */
  mode?: PrepareMode;
  /** Used when the brief does not exist yet and the source cannot tell (or to override what it suggests). */
  brand?: string;
  prefix?: string;
}

export interface PrepareResult {
  kind: string;
  sourceId: string;
  mode?: string;
  /** poc-run: the run's stages. */
  stages: { stageId: string; enabled: boolean }[];
  counts: Record<string, number>;
  warnings: string[];
  conflicts: { added: number; unresolved: number };
  followUps: FollowUp[];
  created: boolean;
}

export function parseSource(source: string): { kind: string; location: string } {
  const match = /^([a-z][a-z0-9-]*):(.+)$/.exec(source ?? '');
  if (!match) throw new BriefError(`--source must be <kind>:<path>, e.g. poc-run:C:\\runs\\20261020-085555-site (got '${source}')`);
  return { kind: match[1], location: match[2] };
}

async function takenSourceIds(root: string): Promise<string[]> {
  const file = briefPath(root, BRIEF_PATHS.sources);
  if (!isFile(file)) return [];
  return (await readJson<SourcesFile>(file)).sources.map((s) => s.id);
}

/** Imports one source into the brief at `dir` (created when it does not exist). */
export async function prepareBrief(dir: string, options: PrepareOptions): Promise<PrepareResult> {
  const { kind, location } = parseSource(options.source);
  const root = path.resolve(dir);
  if (!(kind in SOURCE_KINDS)) {
    throw new BriefError(`unknown source kind '${kind}'; available: ${Object.keys(SOURCE_KINDS).join(', ')} (Figma, codebases and notes: an agent stages them, then --source staged:<dir>; docs/STAGING.md)`);
  }
  if (options.mode !== undefined && kind !== 'poc-run') throw new BriefError(`--mode applies to poc-run sources only (got --mode ${options.mode} for ${kind})`);
  if (kind === 'poc-run') {
    const existed = isFile(briefPath(root, BRIEF_PATHS.manifest));
    const result = await prepareFromPocRun(root, location, options.mode);
    return { kind, ...result, conflicts: { added: 0, unresolved: 0 }, followUps: [], created: !existed };
  }
  const read = (sourceId: string) => {
    if (kind === 'content-model') return contentModelContribution(location, sourceId);
    if (kind === 'crawl') return crawlContribution(location, sourceId, root);
    if (kind === 'ingest') return ingestContribution(location, sourceId, root);
    if (kind === 'staged') return stagedContribution(location, sourceId);
    return markdownContribution(location, sourceId, root);
  };
  // The same folder or file imported again (a crawl re-run, a staged folder the agent fixed) replaces its earlier
  // import instead of disagreeing with it: the earlier one is taken back out first and its source id is reused.
  const file = briefPath(root, BRIEF_PATHS.sources);
  const sources = isFile(file) ? (await readJson<SourcesFile>(file)).sources : [];
  const previous = sources.find((s) => s.kind === kind && path.resolve(s.ref) === path.resolve(location));
  if (previous) {
    await retractSource(root, previous.id);
    return importContribution(root, kind, options, read, previous.id);
  }
  return importContribution(root, kind, options, read);
}

/**
 * The common tail of every adapter but poc-run: a free source id for `kind`, the adapter's contribution, merged into
 * the brief. Exported for readers that are not source kinds of their own (the tests import a crawl through it).
 */
export async function importContribution(
  dir: string, kind: string, options: Pick<PrepareOptions, 'brand' | 'prefix'>, read: (sourceId: string) => Promise<Contribution>,
  reuseId?: string,
): Promise<PrepareResult> {
  const root = path.resolve(dir);
  const sourceId = reuseId ?? allocateSourceId(kind, await takenSourceIds(root));
  const contribution = await read(sourceId);
  const merged = await applyContribution(root, sourceId, contribution, { brand: options.brand, prefix: options.prefix });
  return {
    kind,
    sourceId,
    stages: [],
    counts: contribution.counts,
    warnings: merged.warnings,
    conflicts: merged.conflicts,
    followUps: contribution.followUps,
    created: merged.created,
  };
}
