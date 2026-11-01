// The slice of an existing site the foundation build covers page by page: the fewest live pages that between them
// show every page template, every Page Builder widget and section, and every page type with a URL - plus the home
// page, the pages its navigation links to, and the real ancestors of everything chosen, so the tree the builder sees
// is the site's.
// A second page of each large page type is added so listings and related-item widgets have more than one item.
//
// The rest of the site is not dropped: the full page list stays in inventory/pages.json for the bulk content step.
import type { SourcePage } from './inventory.ts';

export interface SliceOptions {
  culture: string;
  /** URL paths the rendered home page's navigation links to (header first); chosen before coverage. */
  navigationPaths?: readonly string[];
  /** At most this many navigation pages. Default 12. */
  maxNavigation?: number;
  /** Pages chosen for coverage, before ancestors are added. Default 40. */
  max?: number;
  /** Page types with at least this many pages get a second exemplar. Default 20. */
  largeType?: number;
}

export interface SliceCoverage {
  covered: number;
  total: number;
  missing: string[];
}

export interface Slice {
  schemaVersion: 1;
  kind: 'source-slice';
  culture: string;
  pages: { id: string; urlPath: string; contentType: string; template: string | null; reason: string }[];
  coverage: { templates: SliceCoverage; widgets: SliceCoverage; sections: SliceCoverage; contentTypes: SliceCoverage };
}

const targetsOf = (page: SourcePage) => [
  ...(page.template ? [`template:${page.template}`] : []),
  ...page.widgets.map((w) => `widget:${w}`),
  ...page.sections.map((s) => `section:${s}`),
  `type:${page.contentType}`,
];

export function selectSlice(all: readonly SourcePage[], options: SliceOptions): Slice {
  const max = options.max ?? 40;
  const largeType = options.largeType ?? 20;
  // What an anonymous visitor sees: published, and not behind a sign-in.
  const live = all.filter((p) => p.published && !p.secured && p.culture === options.culture);
  const byNode = new Map(live.map((p) => [p.nodeId, p]));
  const chosen = new Map<string, { page: SourcePage; reason: string }>();
  const covered = new Set<string>();
  const choose = (page: SourcePage, reason: string) => {
    if (chosen.has(page.id)) return;
    chosen.set(page.id, { page, reason });
    for (const target of targetsOf(page)) covered.add(target);
  };

  const home = live.find((p) => p.urlPath === '/');
  if (home) choose(home, 'home');
  // The pages the site's own navigation leads to: what a visitor reaches first, and what the menus must link.
  const byPath = new Map(live.map((p) => [p.urlPath.toLowerCase().replace(/\/+$/, '') || '/', p]));
  let navigation = 0;
  for (const raw of options.navigationPaths ?? []) {
    const page = byPath.get(raw.toLowerCase().replace(/\/+$/, '') || '/');
    if (!page || chosen.has(page.id)) continue;
    if (navigation++ >= (options.maxNavigation ?? 12)) break;
    choose(page, 'linked from the navigation');
  }

  // Greedy cover: the page that shows the most not-yet-covered templates, widgets, sections and types; ties go to the
  // shallower page, then the one with more widgets (a richer reference), then the tree order.
  const allTargets = new Set(live.flatMap(targetsOf));
  // The cap counts coverage picks only: navigation pages and the home page come on top of it.
  const before = chosen.size;
  while (chosen.size - before < max) {
    let best: SourcePage | undefined;
    let bestGain = 0;
    for (const page of live) {
      if (chosen.has(page.id)) continue;
      const gain = targetsOf(page).filter((t) => !covered.has(t)).length;
      if (gain > bestGain || (gain === bestGain && gain > 0 && best && (page.level < best.level || (page.level === best.level && page.widgets.length > best.widgets.length)))) {
        best = page;
        bestGain = gain;
      }
    }
    if (!best) break;
    const gained = targetsOf(best).filter((t) => !covered.has(t));
    choose(best, `covers ${gained.slice(0, 4).join(', ')}${gained.length > 4 ? ` and ${gained.length - 4} more` : ''}`);
  }

  // A second exemplar of each large page type, so a listing or a related-items widget has more than one item.
  const counts = new Map<string, number>();
  for (const page of live) counts.set(page.contentType, (counts.get(page.contentType) ?? 0) + 1);
  for (const [type, count] of counts) {
    if (count < largeType) continue;
    const picked = [...chosen.values()].filter((c) => c.page.contentType === type).length;
    if (picked >= 2) continue;
    const next = live.find((p) => p.contentType === type && !chosen.has(p.id));
    if (next) choose(next, `second ${type} (${count} live pages of the type)`);
  }

  // The real ancestors of every chosen page, so the tree is the site's, not one inferred from URLs.
  for (const { page } of [...chosen.values()]) {
    for (let parent = page.parentNodeId === null ? undefined : byNode.get(page.parentNodeId); parent; parent = parent.parentNodeId === null ? undefined : byNode.get(parent.parentNodeId)) {
      choose(parent, `ancestor of ${page.urlPath}`);
    }
  }

  const coverageOf = (prefix: string): SliceCoverage => {
    const total = [...allTargets].filter((t) => t.startsWith(prefix));
    const missing = total.filter((t) => !covered.has(t)).map((t) => t.slice(prefix.length));
    return { covered: total.length - missing.length, total: total.length, missing };
  };
  const pages = [...chosen.values()].sort((a, b) => a.page.urlPath.localeCompare(b.page.urlPath));
  return {
    schemaVersion: 1,
    kind: 'source-slice',
    culture: options.culture,
    pages: pages.map(({ page, reason }) => ({ id: page.id, urlPath: page.urlPath, contentType: page.contentType, template: page.template, reason })),
    coverage: { templates: coverageOf('template:'), widgets: coverageOf('widget:'), sections: coverageOf('section:'), contentTypes: coverageOf('type:') },
  };
}
