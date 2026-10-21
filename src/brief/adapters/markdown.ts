// kfb prepare --source markdown:<dir>: page copy the partner wrote or exported as Markdown. A file whose front
// matter names its page (pageKey, routeKey or path; optionally culture, archetype, parent, navOrder, title) becomes
// content/pages/<pageKey>/<culture>.md verbatim plus a route in sitemap/routes.json; routes with a navOrder make up
// the main menu. A file without such front matter is not guessed at: it is kept as source evidence and listed for
// the agentic notes step, which decides what it is.
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { parseFrontMatter } from '../frontmatter.ts';
import { BRIEF_PATHS, BriefError, briefPath, hashFile, isDirectory, isFile, listFilesRecursive, pageKeyOf, readJson } from '../load.ts';
import type { Archetype, BriefManifest, BriefRoute, NavigationItem, Prov } from '../types.ts';
import { emptyContribution, isSecretPath, makeProv, normaliseCulture, routeKeyOfPath, type Contribution } from './common.ts';

const ROUTE_KEY = /^[a-z0-9][a-z0-9/_-]*$/;

interface Entry {
  file: string;
  routeKey: string;
  pageKey: string;
  culture: string;
  path: string;
  title: string;
  archetype?: string;
  parent: string | null;
  navOrder: number | null;
  body: string;
  prov: Prov;
  sourceUrl?: string;
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

export async function markdownContribution(location: string, sourceId: string, briefDir: string): Promise<Contribution> {
  const dir = path.resolve(location);
  if (!isDirectory(dir)) throw new BriefError(`markdown folder not found: ${dir}`);
  const c = emptyContribution('markdown', dir);
  const manifestFile = briefPath(path.resolve(briefDir), BRIEF_PATHS.manifest);
  const primary = isFile(manifestFile) ? (await readJson<BriefManifest>(manifestFile)).project.primaryLanguage ?? 'en-US' : 'en-US';
  c.project.primaryLanguage = primary;

  const entries: Entry[] = [];
  const unmapped: { file: string; reason: string }[] = [];
  let skipped = 0;
  for (const relative of await listFilesRecursive(dir)) {
    if (!/\.(md|markdown)$/i.test(relative)) continue;
    if (isSecretPath(relative)) {
      skipped++;
      continue;
    }
    const full = path.join(dir, ...relative.split('/'));
    c.sourceFiles[relative] = await hashFile(full);
    const text = await readFile(full, 'utf8');
    const parsed = parseFrontMatter(text);
    const data = parsed.data ?? {};
    const pageKeyIn = str(data.pageKey);
    const routeKeyIn = str(data.routeKey);
    const pathIn = str(data.path);
    if (parsed.error || (!pageKeyIn && !routeKeyIn && !pathIn)) {
      unmapped.push({ file: relative, reason: parsed.error ?? (parsed.data ? 'front matter names no pageKey, routeKey or path' : 'no front matter') });
      continue;
    }
    const routeKey = routeKeyIn ?? (pathIn ? routeKeyOfPath(pathIn) : pageKeyIn!.replace(/--/g, '/'));
    if (!ROUTE_KEY.test(routeKey)) {
      unmapped.push({ file: relative, reason: `routeKey '${routeKey}' is not a route key (lowercase letters, digits, '/', '-', '_')` });
      continue;
    }
    // A first folder named like a culture (en, en-GB, cs-CZ; not 'faq') says the culture when the front matter does not.
    const folder = relative.split('/').length > 1 ? relative.split('/')[0] : '';
    const folderCulture = /^[a-z]{2}(-[A-Za-z]{2,4})?$/i.test(folder) ? normaliseCulture(folder) : undefined;
    const culture = normaliseCulture(str(data.culture)) ?? folderCulture ?? primary;
    const derived: string[] = [];
    const pagePath = pathIn ?? (routeKey === 'home' ? '/' : `/${routeKey}`);
    if (!pathIn) derived.push('path from the route key');
    const heading = /^#\s+(.+)$/m.exec(parsed.body)?.[1]?.trim();
    const title = str(data.title) ?? heading ?? routeKey.split('/').pop()!;
    if (!str(data.title)) derived.push(heading ? 'title from the first heading' : 'title from the route key');
    if (!str(data.archetype)) derived.push('no archetype given');
    const navOrder = typeof data.navOrder === 'number' && Number.isInteger(data.navOrder) ? data.navOrder : null;
    entries.push({
      file: relative,
      routeKey,
      pageKey: pageKeyIn ?? pageKeyOf(routeKey),
      culture,
      path: pagePath.startsWith('/') ? pagePath : `/${pagePath}`,
      title,
      archetype: str(data.archetype),
      parent: str(data.parent) ?? null,
      navOrder,
      body: parsed.body,
      sourceUrl: str(data.sourceUrl),
      prov: makeProv(sourceId, relative, derived.length > 0 ? 'medium' : 'high', derived.length > 0 ? { note: `derived: ${derived.join(', ')}` } : {}),
    });
  }

  // ---- routes: one per routeKey, a variant per culture
  const routes = new Map<string, BriefRoute>();
  for (const entry of entries) {
    const existing = routes.get(entry.routeKey);
    const variant = { path: entry.path, title: entry.title, content: `${entry.pageKey}/${entry.culture}.md`, ...(entry.sourceUrl && /^https?:\/\//.test(entry.sourceUrl) ? { sourceUrl: entry.sourceUrl } : {}) };
    if (existing) {
      if (existing.variants[entry.culture]) {
        c.warnings.push(`${entry.file}: ${entry.routeKey} (${entry.culture}) is already given by another file; this one is left out`);
        unmapped.push({ file: entry.file, reason: `duplicate of ${entry.routeKey} (${entry.culture})` });
        continue;
      }
      existing.variants[entry.culture] = variant;
      if (existing.navOrder === null && entry.navOrder !== null) existing.navOrder = entry.navOrder;
    } else {
      routes.set(entry.routeKey, {
        routeKey: entry.routeKey,
        pageKey: entry.pageKey,
        archetype: entry.archetype ?? (entry.routeKey === 'home' ? 'home' : 'content'),
        parentRouteKey: entry.parent,
        navOrder: entry.navOrder,
        inSitemap: true,
        container: false,
        variants: { [entry.culture]: variant },
        _prov: entry.prov,
      });
    }
    c.pages.push({
      pageKey: entry.pageKey,
      culture: entry.culture,
      frontMatter: { pageKey: entry.pageKey, culture: entry.culture, routeKey: entry.routeKey, title: entry.title, ...(variant.sourceUrl ? { sourceUrl: variant.sourceUrl } : {}), _prov: entry.prov },
      body: entry.body,
    });
  }
  c.routes = [...routes.values()].sort((a, b) => a.routeKey.localeCompare(b.routeKey));
  for (const route of c.routes) {
    if (route.parentRouteKey && !routes.has(route.parentRouteKey)) c.warnings.push(`${route.routeKey} names parent '${route.parentRouteKey}', which no file gives (readiness R-02 checks it against the whole brief)`);
  }
  c.detectedLanguages = [...new Set(entries.map((e) => e.culture))];

  // ---- archetypes: named, no design yet (another source or the reference generator supplies one)
  const ids = [...new Set(c.routes.map((r) => r.archetype))];
  c.archetypes = ids.map((id): Archetype => ({
    id, status: 'missing', routeKeys: c.routes.filter((r) => r.archetype === id).map((r) => r.routeKey), fidelityScore: null,
    _prov: makeProv(sourceId, 'front matter archetype', 'medium', { note: 'markdown carries no design; a captured or generated reference must be added' }),
  }));
  if (c.routes.length > 0 && !c.routes.some((r) => r.archetype !== 'content' || r.routeKey === 'home')) {
    c.warnings.push('no file names an archetype; every page is "content" until the front matter says otherwise');
  }

  // ---- main menu from navOrder (top level: no parent, or a parent outside the menu)
  const inMenu = c.routes.filter((r) => r.navOrder !== null);
  if (inMenu.length > 0) {
    const label = (r: BriefRoute) => (r.variants[primary] ?? Object.values(r.variants)[0]).title;
    const items = (parent: string | null, trail: string[]): NavigationItem[] => inMenu
      .filter((r) => (parent === null ? r.parentRouteKey === null || !inMenu.some((p) => p.routeKey === r.parentRouteKey) : r.parentRouteKey === parent) && !trail.includes(r.routeKey))
      .sort((a, b) => (a.navOrder as number) - (b.navOrder as number) || a.routeKey.localeCompare(b.routeKey))
      .map((r) => {
        const children = items(r.routeKey, [...trail, r.routeKey]);
        return { label: label(r), routeKey: r.routeKey, ...(children.length > 0 ? { children } : {}) };
      });
    c.menus.push({ id: 'main', items: items(null, []), _prov: makeProv(sourceId, 'front matter navOrder + parent', 'high') });
  }

  // ---- files without front matter: evidence for the notes step
  for (const { file } of unmapped) c.files.push({ from: path.join(dir, ...file.split('/')), to: `sources/${sourceId}/unmapped/${file}` });
  if (unmapped.length > 0) {
    c.followUps.push({
      step: 'notes',
      reason: `${unmapped.length} Markdown file(s) do not say which page they are (front matter with pageKey, routeKey or path); the notes step decides what they hold: ${unmapped.slice(0, 5).map((u) => `${u.file} (${u.reason})`).join('; ')}${unmapped.length > 5 ? '; ...' : ''}`,
      refs: unmapped.map((u) => `sources/${sourceId}/unmapped/${u.file}`),
    });
  }
  c.counts = { files: entries.length + unmapped.length, pages: c.pages.length, routes: c.routes.length, unmapped: unmapped.length, ...(skipped ? { skipped } : {}) };
  if (entries.length === 0 && unmapped.length === 0) c.warnings.push(`${dir} holds no Markdown file`);
  return c;
}
