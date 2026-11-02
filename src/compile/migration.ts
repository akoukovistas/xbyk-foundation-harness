// Stage 08 (migration): the rest of an ingested site. Stages 02-07 design and build the slice page by page; this stage
// brings over every other live page of the source from its record (kfb ingest records), so a brief that is only "here
// is the site, make it in Xperience" arrives whole. Its spec is written from the records and stage 07's spec, not by a
// model: which pages exist is read, never chosen.
//
// Scope: every live page, unless the owner gave a sitemap of their own (the brief's sitemap did not come from the
// ingest) or the scope says `migration.decision: designed-only`.
import { existsSync } from 'node:fs';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { LoadedBrief } from '../brief/load.ts';
import type { MigrationIndex } from '../ingest/records.ts';
import { sortKeys } from './poc.ts';

export const MIGRATION_STAGE_ID = '08-migration';

export type MigrationDecision = 'all-live' | 'designed-only';

export interface MigrationScope {
  decision: MigrationDecision;
  decidedBy: string;
  /** The ingest folder whose migration/ the stage reads, when there is one. */
  ingestDir: string | null;
}

/** What the brief says the migration covers (see the file comment). */
export function migrationScope(brief: Pick<LoadedBrief, 'scope' | 'sources' | 'manifest'>): MigrationScope {
  const ingest = brief.sources?.sources.find((source) => source.kind === 'ingest') ?? null;
  const ingestDir = ingest?.ref ?? null;
  const explicit = brief.scope?.migration;
  if (explicit) return { decision: explicit.decision, decidedBy: explicit.decidedBy ?? 'scope', ingestDir };
  if (!ingest) return { decision: 'designed-only', decidedBy: 'no-ingest-source', ingestDir };
  const sitemapSource = (brief.manifest.sections as Record<string, { _prov?: { source?: string } } | undefined>).sitemap?._prov?.source;
  if (sitemapSource && sitemapSource !== ingest.id) return { decision: 'designed-only', decidedBy: 'owner-sitemap', ingestDir };
  return { decision: 'all-live', decidedBy: 'ingest-default', ingestDir };
}

type Spec = Record<string, unknown> & {
  routes: Route[];
  acceptance: { id: string }[];
  channels: { codeName: string; primaryLanguage?: string }[];
  expected: { pageItemsPerChannel: Record<string, number>; routesPerChannelLanguage?: Record<string, number> };
};
interface Route {
  routeKey: string;
  archetype: string;
  channel: string;
  pageType: string;
  template?: string;
  parentRouteKey: string | null;
  navOrder: number | null;
  inSitemap: boolean;
  container: boolean;
  variants: Record<string, { path: string; title: string; designFile?: string; contentSource?: string; slug?: string }>;
}
type IndexRecord = MigrationIndex['records'][number];

const pathKey = (urlPath: string) => urlPath.toLowerCase().replace(/\/+$/, '') || '/';

/** A route key from a URL path: lowercase, the characters a route key allows, unique among `taken`. */
export function routeKeyOf(urlPath: string, taken: Set<string>): string {
  const base = urlPath.toLowerCase().replace(/^\/+|\/+$/g, '').replace(/[^a-z0-9/_-]+/g, '-').replace(/-{2,}/g, '-').replace(/(^|\/)-+|-+(?=\/|$)/g, '$1').replace(/^[^a-z0-9]+/, '') || 'page';
  let key = base;
  for (let n = 2; taken.has(key); n++) key = `${base}-${n}`;
  taken.add(key);
  return key;
}

/** `What A/B tests | Kentico` -> `What A/B tests`: the route title is the page's own, the brand suffix is the layout's. */
export function routeTitleOf(sourceTitle: string, name: string, brand: string): string {
  const suffix = new RegExp(`\\s*[|\\-–—]\\s*${brand.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'i');
  return (sourceTitle.replace(suffix, '').trim() || name).trim();
}

export interface MigrationStageResult {
  enabled: boolean;
  reason?: string;
  added: number;
  redirects: number;
}

const majority = <T>(values: T[]): T | undefined => {
  const counts = new Map<string, { value: T; n: number }>();
  for (const value of values) {
    const key = JSON.stringify(value);
    counts.set(key, { value, n: (counts.get(key)?.n ?? 0) + 1 });
  }
  return [...counts.values()].sort((a, b) => b.n - a.n)[0]?.value;
};

/**
 * Writes <runDir>/stages/08-migration from stage 07's folder and the ingest's migration records. A brief without
 * records, or scoped to the designed pages, gets the stage disabled with the reason.
 */
export async function writeMigrationStage(options: { previousStageDir: string; stageDir: string; scope: MigrationScope; log?: (line: string) => void }): Promise<MigrationStageResult> {
  const log = options.log ?? (() => {});
  const previous = JSON.parse(await readFile(path.join(options.previousStageDir, 'stage-spec.json'), 'utf8')) as Spec;
  const migrationDir = options.scope.ingestDir ? path.join(options.scope.ingestDir, 'migration') : null;
  const indexFile = migrationDir ? path.join(migrationDir, 'MIGRATION.json') : null;
  await rm(options.stageDir, { recursive: true, force: true });
  await mkdir(options.stageDir, { recursive: true });
  await cp(path.join(options.previousStageDir, 'build_resources'), path.join(options.stageDir, 'build_resources'), { recursive: true });

  const disabled = async (reason: string): Promise<MigrationStageResult> => {
    // A disabled stage is not built; only its schema has to hold, which wants an acceptance list (the forms stage,
    // disabled, keeps the stage before it too).
    const spec = { ...previous, schemaVersion: 2, stageId: MIGRATION_STAGE_ID, stageNumber: '08', enabled: false, disabledReason: reason };
    await writeFile(path.join(options.stageDir, 'stage-spec.json'), `${JSON.stringify(sortKeys(spec), null, 2)}\n`, 'utf8');
    return { enabled: false, reason, added: 0, redirects: 0 };
  };
  if (options.scope.decision === 'designed-only') return disabled(`The migration covers the designed pages only (${options.scope.decidedBy}).`);
  if (!indexFile || !existsSync(indexFile)) return disabled('No migration records: run kfb ingest records on the ingest folder to bring over the pages outside the slice.');
  const index = JSON.parse(await readFile(indexFile, 'utf8')) as MigrationIndex;

  const channel = previous.channels.find((c) => (c as { portRole?: string }).portRole === 'primary') ?? previous.channels[0];
  const language = channel.primaryLanguage ?? (previous.primaryLanguage as string);
  const brand = String(previous.brand ?? '');
  const routes = previous.routes.map((route) => ({ ...route }));
  const byPath = new Map(routes.flatMap((route) => Object.values(route.variants).map((variant) => [pathKey(variant.path), route] as const)));

  // The built shape of each source page type: what the slice pages of that type became.
  const designedAs = new Map<string, Route[]>();
  for (const record of index.records) {
    const route = byPath.get(pathKey(record.urlPath));
    if (!route || route.container) continue;
    designedAs.set(record.contentType, [...(designedAs.get(record.contentType) ?? []), route]);
  }
  const shapeOf = (sourceType: string) => {
    const examples = designedAs.get(sourceType) ?? routes.filter((r) => !r.container && r.routeKey !== 'home');
    return majority(examples.map((r) => ({ archetype: r.archetype, pageType: r.pageType, ...(r.template ? { template: r.template } : {}) })))!;
  };

  const taken = new Set(routes.map((route) => route.routeKey));
  const keyOf = new Map<string, string>();
  for (const record of index.records) {
    const route = byPath.get(pathKey(record.urlPath));
    if (route) keyOf.set(record.id, route.routeKey);
  }
  const redirects: { from: string; to: string; recordId: string }[] = [];
  const toMigrate: IndexRecord[] = [];
  for (const record of index.records) {
    if (keyOf.has(record.id)) continue;
    if (record.redirectTo) redirects.push({ from: record.urlPath, to: record.redirectTo, recordId: record.id });
    else toMigrate.push(record);
  }
  // The tree follows the URLs: an Xperience page is served at its parent's path plus its own slug, so each migrated
  // page sits under the route at its path's parent, and a level no live source page holds (an unpublished folder, a
  // URL alias prefix) becomes a structural container, as the slice's own containers are.
  const containerShape = majority(routes.filter((r) => r.container).map((r) => ({ archetype: r.archetype, pageType: r.pageType, ...(r.template ? { template: r.template } : {}) })));
  const containers: Route[] = [];
  const parentPathOf = (urlPath: string) => urlPath.replace(/\/+$/, '').replace(/\/[^/]*$/, '') || '/';
  const ensureParent = (urlPath: string): string | null => {
    const parentPath = parentPathOf(urlPath);
    if (parentPath === '/') return null;
    const existing = byPath.get(pathKey(parentPath));
    if (existing) return existing.routeKey;
    if (!containerShape) return null;
    const container: Route = {
      routeKey: routeKeyOf(parentPath, taken), ...containerShape, channel: channel.codeName, parentRouteKey: ensureParent(parentPath),
      navOrder: null, inSitemap: false, container: true,
      variants: { [language]: { path: parentPath, title: parentPath.split('/').pop()!.replace(/[-_]+/g, ' ').trim() } },
    };
    byPath.set(pathKey(parentPath), container);
    containers.push(container);
    return container.routeKey;
  };
  // Shallow paths first, so a page that is also a parent claims its path before a container could.
  toMigrate.sort((a, b) => a.urlPath.split('/').length - b.urlPath.split('/').length || a.urlPath.localeCompare(b.urlPath));
  const migrated: Route[] = [];
  const sourceTypes = new Map<string, number>();
  for (const record of toMigrate) {
    sourceTypes.set(record.contentType, (sourceTypes.get(record.contentType) ?? 0) + 1);
    const route: Route = {
      routeKey: routeKeyOf(record.urlPath, taken),
      ...shapeOf(record.contentType),
      channel: channel.codeName,
      parentRouteKey: null,
      navOrder: null,
      inSitemap: record.inSitemap ?? true,
      container: false,
      variants: { [language]: { path: record.urlPath, title: routeTitleOf(record.title, record.title || record.urlPath.split('/').pop() || record.urlPath, brand) } },
    };
    keyOf.set(record.id, route.routeKey);
    byPath.set(pathKey(record.urlPath), route);
    migrated.push(route);
  }
  for (const route of migrated) route.parentRouteKey = ensureParent(Object.values(route.variants)[0].path);
  routes.push(...containers, ...migrated);

  const added = toMigrate.length;
  const expected = { ...previous.expected, pageItemsPerChannel: { ...previous.expected.pageItemsPerChannel } };
  expected.pageItemsPerChannel[channel.codeName] = (expected.pageItemsPerChannel[channel.codeName] ?? 0) + added + containers.length;
  if (expected.routesPerChannelLanguage) {
    const key = `${channel.codeName}:${language}`;
    expected.routesPerChannelLanguage = { ...expected.routesPerChannelLanguage, [key]: (expected.routesPerChannelLanguage[key] ?? 0) + added + containers.length };
  }
  const notRendered = toMigrate.filter((record) => record.sourceStatus !== 200).map((record) => ({ path: record.urlPath, status: record.sourceStatus }));
  const migration = {
    index: 'migration/MIGRATION.json',
    sourceCode: 'migration/source-code',
    platform: index.platform,
    decision: options.scope.decision,
    decidedBy: options.scope.decidedBy,
    sourceHosts: index.sourceHosts,
    sourceSite: index.sourceSite ?? null,
    pages: added,
    designed: keyOf.size - added,
    containers: containers.map((route) => Object.values(route.variants)[0].path),
    redirects: redirects.map(({ from, to }) => ({ from, to })),
    notRenderedOnSource: notRendered,
    notMigrated: { unpublished: index.counts.unpublished, secured: index.counts.secured },
    ledger: '.harness/migration/ledger.json',
  };
  const acceptance = [
    { id: 'A-08-01', gate: 'migration', severity: 'blocker', check: `migrated()==${added}`, text: `Every one of the ${added} source pages outside the slice exists in the ${channel.codeName} channel at its source path, created by tools/migrate/run.mjs from its record in build_resources/migration/records (the ledger lists each record as migrated).` },
    { id: 'A-08-02', gate: 'migration', severity: 'blocker', check: `redirects()==${redirects.length}`, text: `Each of the ${redirects.length} source redirect pages answers a redirect to its target: ${redirects.map((r) => `${r.from} -> ${r.to}`).join('; ') || 'none'}.` },
    { id: 'A-08-03', gate: 'migration', severity: 'blocker', check: 'links()', text: `No page links to the source site (${index.sourceHosts.join(', ')}) for a page this build serves, and every link to a path of this site resolves: menus, footer and content alike.` },
    { id: 'A-08-04', gate: 'smoke', severity: 'blocker', check: 'routes()', text: `Every route, the ${keyOf.size - added} designed and the ${added} migrated, answers 200 with its title, its language and a canonical link, and the sitemap lists the routes the source sitemap listed.` },
    { id: 'A-08-05', gate: 'ci-store', severity: 'blocker', check: 'ciStore()', text: 'The migrated content round-trips: after the migration, re-serializing changes 0 files under App_Data/CIRepository.' },
    { id: 'A-08-06', gate: 'judge', severity: 'blocker', check: 'mapping()', text: 'tools/migrate maps every source page type and every source widget the records use onto the content model (content-item-first, links as selectors, assets as content items); a value it drops is listed in docs/MIGRATION-REPORT.md with the reason, and nothing is invented.' },
    { id: 'A-08-07', gate: 'runtime-judge', severity: 'blocker', check: 'sample()', text: 'A sample of migrated pages, at least one per source page type and per source widget, shows the content of its record: headings, copy, images, links and the order of the widgets.' },
    { id: 'A-08-08', gate: 'migration', severity: 'blocker', check: 'assets()', text: `Every image and file the migrated records use is an asset of this build, uploaded once and reused: no migrated page loads an image or file from the source hosts (${index.sourceHosts.join(', ')}).` },
    { id: 'A-08-09', gate: 'migration', severity: 'blocker', check: 'tree()', text: 'Every migrated page sits under the page its record names as parent (the nearest live ancestor in the source tree), so breadcrumbs and child listings are the source\'s.' },
    { id: 'A-08-10', gate: 'migration', severity: 'blocker', check: 'rerun()', text: 'Running tools/migrate/run.mjs again creates and changes nothing: the ledger keys every page, item and asset by its source identity.' },
    { id: 'A-08-11', gate: 'smoke', severity: 'blocker', check: 'placeholders()', text: 'No migrated page renders a resource key, template token, raw JSON or Page Builder markup where the source showed copy.' },
    { id: 'A-08-12', gate: 'judge', severity: 'minor', check: 'report()', text: 'docs/MIGRATION-REPORT.md gives the pages migrated per source type, the widgets mapped per source widget, the redirects, the pages that did not render on the source and every value left behind with the reason.' },
  ];
  const spec: Spec = {
    ...previous,
    schemaVersion: 2,
    stageId: MIGRATION_STAGE_ID,
    stageNumber: '08',
    enabled: true,
    routes,
    expected,
    migration,
    acceptance,
    invariantsFromPreviousStages: [...new Set([...((previous.invariantsFromPreviousStages as string[] | undefined) ?? []), ...previous.acceptance.map((item) => item.id)])],
    contentModelDocs: [...((previous.contentModelDocs as string[] | undefined) ?? []).filter((doc) => doc !== 'forms.md'), 'migration.md'],
    notes: [
      `Stage 08 brings over the ${added} live source pages outside the slice from their records (${options.scope.decidedBy}); ${redirects.length} source redirect page(s) become redirects. ${index.counts.unpublished} unpublished and ${index.counts.secured} secured source pages are not migrated.`,
    ],
  };
  delete (spec as Record<string, unknown>).forms;
  delete (spec as Record<string, unknown>).disabledReason;

  await cp(migrationDir!, path.join(options.stageDir, 'build_resources', 'migration'), { recursive: true });
  await writeFile(path.join(options.stageDir, 'build_resources', 'content_model', 'migration.md'), migrationDocument({ index, added, redirects, sourceTypes, shapeOf, notRendered, scope: options.scope }), 'utf8');
  await writeFile(path.join(options.stageDir, 'stage-spec.json'), `${JSON.stringify(sortKeys(spec), null, 2)}\n`, 'utf8');
  log(`    stage 08: ${added} page(s) to migrate, ${redirects.length} redirect(s), ${notRendered.length} not rendered on the source`);
  return { enabled: true, added, redirects: redirects.length };
}

function migrationDocument(input: {
  index: MigrationIndex; added: number; redirects: { from: string; to: string }[]; sourceTypes: Map<string, number>;
  shapeOf: (type: string) => { archetype: string; pageType: string; template?: string }; notRendered: { path: string; status: number }[]; scope: MigrationScope;
}): string {
  const lines = [
    '# Migration',
    '',
    `Every live page of the source site comes over (${input.scope.decidedBy}). The ${input.index.counts.designed} designed pages were built page by page in`,
    `stages 02-07; this stage brings the other ${input.added} from their records. ${input.index.counts.unpublished} unpublished and ${input.index.counts.secured} secured pages stay behind.`,
    '',
    '## Inputs',
    '',
    '- `migration/MIGRATION.json`: the index (id, path, source type, title, parent, designed or not).',
    '- `migration/records/<node>-<culture>.json`: one page each - tree, URL, source type, its own fields, the Page Builder',
    '  content (sections, widgets, their properties) and the template. The designed pages\' records show what each source',
    '  value became: read a designed page\'s record beside the built page (Management API) before mapping a type.',
    '- `migration/source-code/`: the source\'s component code and views, to read how a property was rendered.',
    '',
    '## Source page types to migrate',
    '',
    '| Source type | Pages | Built as (page type, archetype, template) |',
    '| --- | --- | --- |',
    ...[...input.sourceTypes].sort((a, b) => b[1] - a[1]).map(([type, count]) => {
      const shape = input.shapeOf(type);
      return `| ${type} | ${count} | ${shape.pageType}, ${shape.archetype}${shape.template ? `, ${shape.template}` : ''} |`;
    }),
    '',
    '## Rules',
    '',
    '1. The content model holds: a business object (post, person, story, resource) is a reusable item the page references;',
    '   copy over 120 characters is a Passage; links are selectors to the migrated page, never a typed URL to the source.',
    '2. A source widget becomes the widget the content model maps it to; the designed pages are the worked examples.',
    '3. Images and files become assets (content items) once each, reused wherever the source reused them.',
    '4. A link to a page of the source site (any of the source hosts) points at the migrated page.',
    '5. Nothing is invented: a value with no place in the model is listed in docs/MIGRATION-REPORT.md.',
    '',
    '## Redirects',
    '',
    ...(input.redirects.length ? input.redirects.map((r) => `- ${r.from} -> ${r.to}`) : ['None.']),
    '',
    '## Did not render on the source',
    '',
    `${input.notRendered.length ? input.notRendered.map((r) => `${r.path} (HTTP ${r.status})`).join(', ') : 'None.'} These are migrated from their records like the rest; their title is the page name.`,
    '',
  ];
  return `${lines.join('\n')}\n`;
}
