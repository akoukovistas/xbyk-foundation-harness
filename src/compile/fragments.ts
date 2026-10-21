// The POC's "fragments" phase on the shim (Invoke-Ingest.ps1: render-webpage-items.mjs, then render-asset-table.mjs),
// with one change the plan asks for: the brief's routes are the tree. render-webpage-items.mjs runs unchanged over the
// synthesised SITE-MAP / DESIGN-PAGE-MAP and supplies what a brief may leave out (page type and template from the
// archetype and the content model, the family and page id, container nodes for a parent the brief does not list);
// every route key, archetype, parent, order, sitemap flag and variant the brief states then wins, and the tree and the
// page table are rendered again from the result with the script's own renderTree/renderTable.
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { renderTable, renderTree, type SkeletonRoute } from '../../compile/poc/scripts/render-webpage-items.mjs';
import { isFile, readJson, writeJson } from '../brief/load.ts';
import type { BriefRoute } from '../brief/types.ts';
import { runPocScript, sortKeys } from './poc.ts';
import { designFileOf, type ShimResult } from './shim.ts';

interface Skeleton {
  schemaVersion: number;
  kind: string;
  generatedAt?: string;
  note?: string;
  channel: { codeName: string; displayName: string; primaryLanguage: string; languages: string[] };
  routes: SkeletonRoute[];
}

/** render-webpage-items.mjs byTreeOrder: home first, then segment by segment in en ordinal-ish order. */
export function byTreeOrder(left: { routeKey: string }, right: { routeKey: string }): number {
  if (left.routeKey === 'home') return -1;
  if (right.routeKey === 'home') return 1;
  const a = left.routeKey.split('/');
  const b = right.routeKey.split('/');
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    if (a[index] === undefined) return -1;
    if (b[index] === undefined) return 1;
    if (a[index] !== b[index]) return a[index].localeCompare(b[index], 'en');
  }
  return 0;
}

function overlay(route: BriefRoute, derived: SkeletonRoute | undefined, shim: ShimResult): SkeletonRoute {
  const variants: SkeletonRoute['variants'] = {};
  for (const [culture, variant] of Object.entries(route.variants)) {
    const out: SkeletonRoute['variants'][string] = { path: variant.path, title: variant.title };
    if (variant.slug !== undefined) out.slug = variant.slug;
    if (variant.design) out.designFile = designFileOf(variant.design);
    if (variant.sourceUrl !== undefined) out.sourceUrl = variant.sourceUrl;
    const contentSource = shim.contentFiles.get(`${route.routeKey}\u0000${culture}`);
    if (contentSource !== undefined) out.contentSource = contentSource;
    variants[culture] = out;
  }
  return {
    routeKey: route.routeKey,
    archetype: route.archetype,
    channel: shim.primaryChannel,
    pageType: route.pageType ?? derived?.pageType ?? `${shim.prefix}.StandardContentPage`,
    template: route.template ?? derived?.template ?? `${shim.prefix}.Templates.Inner`,
    parentRouteKey: route.parentRouteKey,
    navOrder: route.navOrder ?? null,
    inSitemap: route.inSitemap,
    container: route.container,
    variants,
    ...(derived?.menuPath ? { menuPath: derived.menuPath } : {}),
    family: derived?.family ?? (route.container ? `${route.routeKey.split('/').pop()}-container` : route.archetype),
    pageId: derived?.pageId ?? shim.pageIds.get(route.routeKey),
    synthesised: undefined,
  };
}

export interface FragmentsResult {
  routes: number;
  /** Containers render-webpage-items added for a parent the brief does not list. */
  addedContainers: string[];
  assetTable: boolean;
}

export async function renderFragments(shim: ShimResult): Promise<FragmentsResult> {
  const runDir = shim.runDir;
  const logDir = path.join(runDir, 'logs');
  const languages = [shim.primaryLanguage, ...shim.languages];
  const args = [
    '--run', runDir, '--prefix', shim.prefix, '--brand', shim.brand, '--primary-language', shim.primaryLanguage,
    '--languages', languages.join(','), '--channel-code', shim.primaryChannel,
    '--content-model', path.join(runDir, 'content-model', 'artifacts', 'CONTENT-MODEL.json'),
  ];
  await runPocScript('render-webpage-items.mjs', args, { logDir });
  const fragments = path.join(runDir, 'spec', 'fragments');
  const skeletonPath = path.join(fragments, 'routes.json');
  const skeleton = await readJson<Skeleton>(skeletonPath);
  const derived = new Map(skeleton.routes.map((route) => [route.routeKey, route]));

  const routes = shim.routes.map((route) => overlay(route, derived.get(route.routeKey), shim));
  const keys = new Set(routes.map((route) => route.routeKey));
  const addedContainers: string[] = [];
  for (const route of skeleton.routes) {
    if (keys.has(route.routeKey) || route.container !== true) continue;
    // Only a container some brief route needs as its parent; anything else the script derived is not the owner's tree.
    if (!routes.some((r) => r.parentRouteKey === route.routeKey || r.routeKey.startsWith(`${route.routeKey}/`))) continue;
    routes.push({ ...route, channel: shim.primaryChannel });
    keys.add(route.routeKey);
    addedContainers.push(route.routeKey);
  }
  routes.sort(byTreeOrder);

  const domain = shim.hasSourceUrl ? new URL(String((await readJson<{ target: { url: string } }>(path.join(runDir, 'discovery', 'SITE-MAP.json'))).target.url)).hostname : undefined;
  await writeFile(path.join(fragments, 'webpage-items.tree.md'), renderTree(routes, { brand: shim.brand, channelCode: shim.primaryChannel, primary: shim.primaryLanguage, domain, languages }), 'utf8');
  await writeFile(path.join(fragments, 'webpage-items.table.md'), renderTable(routes, { languages, primary: shim.primaryLanguage }), 'utf8');
  await writeJson(skeletonPath, sortKeys({
    ...skeleton,
    note: `${skeleton.note ?? ''} Route keys, parents, order and variants are the foundation brief's (sitemap/routes.json).`.trim(),
    routes: routes.map(({ family, pageId, synthesised, ...route }) => ({ ...route, family, pageId, synthesised })),
  }));

  let assetTable = false;
  if (isFile(path.join(runDir, 'out', 'html_design', 'ASSET-MANIFEST.json'))) {
    await runPocScript('render-asset-table.mjs', ['--run', runDir], { logDir });
    assetTable = true;
  }
  return { routes: routes.length, addedContainers, assetTable };
}

/** The rendered tree, for tests and the stage plan. */
export async function readTreeFragment(runDir: string): Promise<string> {
  return readFile(path.join(runDir, 'spec', 'fragments', 'webpage-items.tree.md'), 'utf8');
}
