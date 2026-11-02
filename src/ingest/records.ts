// The migration's input: one record per live page of the source site, in one shape whatever the platform, beside an
// index and the source code of the components the pages use. The slice (slice.ts) is what the foundation designs
// page by page; these records are what the migration stage (packs/kentico.migration) brings over for every page, so
// an existing site with no other brief arrives whole, not as a sample.
//
// Written to <ingest>/migration/: MIGRATION.json, records/<node>-<culture>.json, source-code/<path as in the source>.
// The rendered <title> comes from the running source site; everything else from the platform adapter.
import { existsSync } from 'node:fs';
import { cp, mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { SourceInventory, SourcePage } from './inventory.ts';
import type { Slice } from './slice.ts';

export const MIGRATION_DIR = 'migration';

export interface MigrationRecord {
  schemaVersion: 1;
  kind: 'migration-record';
  id: string;
  culture: string;
  urlPath: string;
  treePath: string;
  /** The nearest live ancestor's record id; null at the top. */
  parentId: string | null;
  order: number | null;
  contentType: string;
  name: string;
  /** The <title> the source site serves; '' when the page did not render. */
  title: string;
  /** HTTP status the source site answered with (a redirect page answers 30x). */
  sourceStatus: number;
  /** Where the source page redirects to, when it is a redirect rather than a page. */
  redirectTo?: string;
  inMenu: boolean;
  /** The source site's sitemap.xml lists the page; null when the source serves no sitemap. */
  inSitemap: boolean | null;
  /** In the slice: the foundation stages built this page already. */
  designed: boolean;
  /** Platform identities other content links the page by (KX: nodeGuid, documentGuid). */
  keys: Record<string, string>;
  template: unknown;
  fields: Record<string, unknown>;
  pageBuilder: unknown;
}

export interface MigrationIndex {
  schemaVersion: 1;
  kind: 'migration-index';
  platform: string;
  culture: string;
  /** Hosts the source site answered on; a link to one of them is a link into the site, wherever it points. */
  sourceHosts: string[];
  /** The running source site the records were read from: files it serves itself (KX: ~/getmedia/...) download from it. */
  sourceSite: string;
  counts: { pages: number; live: number; designed: number; toMigrate: number; unpublished: number; secured: number };
  records: { id: string; file: string; urlPath: string; contentType: string; title: string; parentId: string | null; designed: boolean; sourceStatus: number; inSitemap: boolean | null; redirectTo?: string }[];
  /** Component source files copied for the migration's mapper, relative to source-code/. */
  sourceCode: string[];
}

export interface PageData {
  keys: Record<string, string>;
  fields: Record<string, unknown>;
  pageBuilder: unknown;
  template: unknown;
}

export const recordFileOf = (page: Pick<SourcePage, 'nodeId' | 'culture'>) => `records/${page.nodeId}-${page.culture}.json`;

/** The pages the migration covers: what an anonymous visitor sees in the culture. */
export function livePages(pages: readonly SourcePage[], culture: string): SourcePage[] {
  return pages.filter((page) => page.published && !page.secured && page.culture === culture);
}

/**
 * The nearest live ancestor of each page, by the source tree: an unpublished page between them is skipped, and a node
 * the page list does not hold (a folder with no URL) is passed by its tree path.
 */
export function liveParents(all: readonly SourcePage[], live: readonly SourcePage[]): Map<string, string | null> {
  const byNode = new Map(all.map((page) => [page.nodeId, page]));
  const liveNodes = new Map(live.map((page) => [page.nodeId, page.id]));
  const liveByTreePath = new Map(live.map((page) => [page.treePath.toLowerCase(), page.id]));
  const byTreePath = (treePath: string): string | null => {
    const segments = treePath.toLowerCase().split('/').filter(Boolean);
    for (let length = segments.length - 1; length > 0; length--) {
      const id = liveByTreePath.get(`/${segments.slice(0, length).join('/')}`);
      if (id) return id;
    }
    return null;
  };
  const parents = new Map<string, string | null>();
  for (const page of live) {
    let parent = page.parentNodeId === null ? undefined : byNode.get(page.parentNodeId);
    while (parent && !liveNodes.has(parent.nodeId)) parent = parent.parentNodeId === null ? undefined : byNode.get(parent.parentNodeId);
    parents.set(page.id, parent ? liveNodes.get(parent.nodeId)! : page.parentNodeId === null ? null : byTreePath(page.treePath));
  }
  return parents;
}

/** Hosts a domain list names, with a leading `admin.` (the administration's own host) also as the site host. */
export function sourceHostsOf(domains: readonly string[], url?: string): string[] {
  const hosts = new Set<string>();
  for (const domain of [...domains, ...(url ? [url] : [])]) {
    let host = domain.trim();
    try {
      host = new URL(/^[a-z]+:\/\//i.test(host) ? host : `https://${host}`).host;
    } catch {
      continue;
    }
    hosts.add(host.toLowerCase());
    if (/^admin\./i.test(host)) hosts.add(host.slice('admin.'.length).toLowerCase());
  }
  return [...hosts].sort();
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
export function titleOf(html: string): string {
  const raw = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '';
  return raw
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, entity: string) => {
      if (entity[0] === '#') return String.fromCodePoint(entity[1].toLowerCase() === 'x' ? parseInt(entity.slice(2), 16) : Number(entity.slice(1)));
      return ENTITIES[entity.toLowerCase()] ?? whole;
    })
    .replace(/\s+/g, ' ')
    .trim();
}

export interface RenderedPage {
  status: number;
  title: string;
  /** Where a redirect that is not the same page (another path, another host) points. */
  redirectTo?: string;
}

const samePath = (a: string, b: string) => a.toLowerCase().replace(/\/+$/, '') === b.toLowerCase().replace(/\/+$/, '');
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The page's status and <title>. A redirect to the same path in another case (the platform's lowercase URLs) is the
 * page itself and is followed; any other redirect is recorded. A site that rate-limits (429) is waited out.
 */
export async function fetchTitle(url: string, fetcher: typeof fetch = fetch): Promise<RenderedPage> {
  let target = url;
  for (let attempt = 0; attempt < 10; attempt++) {
    let response: Response;
    try {
      response = await fetcher(target, { redirect: 'manual', signal: AbortSignal.timeout(120_000) });
    } catch {
      return { status: 0, title: '' };
    }
    if (response.status === 429) {
      const after = Number(response.headers.get('retry-after'));
      await pause(Number.isFinite(after) && after > 0 ? Math.min(after, 60) * 1000 : 2000 * (attempt + 1));
      continue;
    }
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) return { status: response.status, title: '' };
      const next = new URL(location, target);
      const from = new URL(target);
      if (next.host === from.host && samePath(next.pathname, from.pathname) && next.href !== from.href) {
        target = next.href;
        continue;
      }
      return { status: response.status, title: '', redirectTo: next.host === from.host ? `${next.pathname}${next.search}` : next.href };
    }
    return { status: response.status, title: response.status === 200 ? titleOf(await response.text()) : '' };
  }
  return { status: 429, title: '' };
}

/** Runs `work` over the items with at most `limit` at a time, in order of the results. */
export async function mapLimit<T, R>(items: readonly T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await work(items[index]);
    }
  }));
  return results;
}

export interface WriteRecordsOptions {
  out: string;
  inventory: SourceInventory;
  pages: readonly SourcePage[];
  culture: string;
  slice: Slice | null;
  /** The platform adapter's reading of each live page, by page id. */
  data: ReadonlyMap<string, PageData>;
  /** The running source site, for each page's rendered <title>. */
  url: string;
  log?: (line: string) => void;
  fetchPage?: (url: string) => Promise<RenderedPage>;
  /** The source's sitemap.xml body, or null when it serves none. */
  fetchSitemap?: (url: string) => Promise<string | null>;
}

/** The paths a sitemap.xml lists, lowercased without a trailing slash. */
export function sitemapPaths(xml: string): Set<string> {
  const paths = new Set<string>();
  for (const match of xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)) {
    try {
      paths.add(new URL(match[1].replace(/&amp;/g, '&')).pathname.toLowerCase().replace(/\/+$/, '') || '/');
    } catch {
      // not a URL
    }
  }
  return paths;
}

async function fetchSitemap(url: string): Promise<string | null> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(300_000) });
    return response.status === 200 ? await response.text() : null;
  } catch {
    return null;
  }
}

export async function writeMigrationRecords(options: WriteRecordsOptions): Promise<MigrationIndex> {
  const log = options.log ?? (() => {});
  const dir = path.join(options.out, MIGRATION_DIR);
  // The folder's contents, not the folder: a shell or an editor open in it would hold the folder itself.
  for (const entry of ['records', 'source-code', 'MIGRATION.json']) await rm(path.join(dir, entry), { recursive: true, force: true });
  await mkdir(path.join(dir, 'records'), { recursive: true });
  const live = livePages(options.pages, options.culture);
  const parents = liveParents(options.pages, live);
  const designed = new Set((options.slice?.pages ?? []).map((page) => page.id));
  const base = options.url.replace(/\/+$/, '');
  const fetchPage = options.fetchPage ?? fetchTitle;
  const sitemapXml = await (options.fetchSitemap ?? fetchSitemap)(`${base}/sitemap.xml`);
  const listed = sitemapXml === null ? null : sitemapPaths(sitemapXml);
  let done = 0;
  const rendered = await mapLimit(live, 3, async (page) => {
    const result = await fetchPage(`${base}${page.urlPath === '/' ? '/' : page.urlPath}`);
    if (++done % 100 === 0) log(`  titles: ${done} of ${live.length}`);
    return result;
  });

  const index: MigrationIndex['records'] = [];
  for (const [i, page] of live.entries()) {
    const data = options.data.get(page.id);
    const record: MigrationRecord = {
      schemaVersion: 1, kind: 'migration-record', id: page.id, culture: page.culture, urlPath: page.urlPath, treePath: page.treePath,
      parentId: parents.get(page.id) ?? null, order: page.order, contentType: page.contentType, name: page.name,
      title: rendered[i].title, sourceStatus: rendered[i].status, ...(rendered[i].redirectTo ? { redirectTo: rendered[i].redirectTo } : {}), inMenu: page.inMenu,
      inSitemap: listed === null ? null : listed.has(page.urlPath.toLowerCase().replace(/\/+$/, '') || '/'), designed: designed.has(page.id),
      keys: data?.keys ?? {}, template: data?.template ?? null, fields: data?.fields ?? {}, pageBuilder: data?.pageBuilder ?? null,
    };
    const file = recordFileOf(page);
    await writeFile(path.join(dir, file), `${JSON.stringify(record, null, 2)}\n`, 'utf8');
    index.push({ id: page.id, file, urlPath: page.urlPath, contentType: page.contentType, title: record.title, parentId: record.parentId, designed: record.designed, sourceStatus: record.sourceStatus, inSitemap: record.inSitemap, ...(record.redirectTo ? { redirectTo: record.redirectTo } : {}) });
  }

  // The code of every widget, section and template the live pages use: how the source rendered each property.
  const used = new Set(live.flatMap((page) => [...page.widgets, ...page.sections, ...(page.template ? [page.template] : [])]));
  const root = options.inventory.source.root;
  const files = new Set<string>();
  for (const component of options.inventory.components) {
    if (!used.has(component.identifier) || !component.source.file) continue;
    files.add(path.posix.dirname(component.source.file));
    for (const view of component.views) files.add(view);
  }
  const sourceCode: string[] = [];
  for (const relative of [...files].sort()) {
    const from = path.join(root, ...relative.split('/'));
    if (!existsSync(from)) continue;
    await cp(from, path.join(dir, 'source-code', ...relative.split('/')), { recursive: true });
    sourceCode.push(relative);
  }

  const result: MigrationIndex = {
    schemaVersion: 1, kind: 'migration-index', platform: options.inventory.source.platform, culture: options.culture,
    sourceHosts: sourceHostsOf(options.inventory.sites.flatMap((site) => site.domains), options.url),
    sourceSite: base,
    counts: {
      pages: options.pages.length, live: live.length, designed: index.filter((r) => r.designed).length, toMigrate: index.filter((r) => !r.designed).length,
      unpublished: options.pages.filter((p) => !p.published && p.culture === options.culture).length,
      secured: options.pages.filter((p) => p.published && p.secured && p.culture === options.culture).length,
    },
    records: index,
    sourceCode,
  };
  await writeFile(path.join(dir, 'MIGRATION.json'), `${JSON.stringify(result, null, 2)}\n`, 'utf8');
  return result;
}
