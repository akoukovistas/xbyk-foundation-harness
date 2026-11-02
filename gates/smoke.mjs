#!/usr/bin/env node
// G7 — HTTP smoke against the running site. Every channel, every route, every language it serves.
//
// The rule this gate exists to enforce: a 200 is not evidence a page is correct. So it reads what the
// page says about itself — its title, its declared language, its canonical link — and it checks the two
// documents that describe the whole site, robots.txt and sitemap.xml, against the route table.
//
//   node gates/smoke.mjs --spec <stage-spec.resolved.json> --workspace <path> --out <gate.json>

import path from 'node:path';
import { readdir, readFile } from 'node:fs/promises';

import { main, isMain, finding, requirementFor, severityFor } from './lib/gate.mjs';
import { exists, shorten } from './lib/fs.mjs';
import { get, getAll, joinUrl } from './lib/http.mjs';
import { searchPages } from './lib/search-pages.mjs';
import { title, htmlLang, canonical, hrefs, sitemapLocations, robotsSitemaps, visibleText, looksLikeErrorPage } from './lib/html.mjs';

const GATE = 'smoke';

function report(ctx, checkId, sentence, evidence, { severity = null } = {}) {
  return finding({
    requirement: requirementFor(ctx.spec, GATE, checkId, sentence),
    severity: severity ?? severityFor(ctx.spec, GATE, checkId),
    evidence,
    reproduce: `node gates/smoke.mjs --only ${checkId} --spec <spec> --workspace <workspace>`,
  });
}

/** Dotted PascalCase product names that legitimately appear in prose. */
const DOTTED_NAMES = new Set(['ASP.NET', 'ADO.NET', 'VB.NET', 'ML.NET']);

/**
 * Resource keys and template tokens that reached the visible text: "Site.Name", "Theme.SwitchToDark",
 * "{{ brand }}", "{$ Footer.Address $}", "[object Object]". A page can return 200 with its header reading
 * "Site.Name", and nothing else in this gate would notice. Code and preformatted blocks are excluded so a
 * post about Microsoft.Extensions.Logging does not trip the check, and `knownCopy` - the source site's own
 * text, lower-cased - excuses a dotted name the customer actually uses in prose.
 */
export function placeholderTokens(html, knownCopy = '') {
  const prose = html.replace(/<(pre|code|textarea|script|style)\b[\s\S]*?<\/\1\s*>/gi, ' ');
  const text = visibleText(prose);
  const hits = new Set();
  const macro = /\{\{[^{}]{1,80}\}\}|\{\$[^$]{1,80}\$\}|\[object Object\]/g;
  for (const match of text.matchAll(macro)) hits.add(match[0]);
  for (const match of text.replace(macro, ' ').matchAll(/(?<![\w./@-])[A-Z][A-Za-z0-9]+(?:\.[A-Z][A-Za-z0-9]+)+(?![\w./-])/g)) {
    const token = match[0];
    if (DOTTED_NAMES.has(token)) continue;
    if (knownCopy && knownCopy.includes(token.toLowerCase())) continue;
    hits.add(token);
  }
  return [...hits].slice(0, 12);
}

/**
 * Every text file under build_resources/content_source, html_design and migration (the records of the pages stage 08
 * brings over), lower-cased, so the customer's own dotted names pass: copy an ingested site carries ("Lucene.NET") is
 * in the design pages, not always in content_source.
 * Only a design page's visible text counts, so a token in its scripts or attributes cannot excuse a placeholder.
 */
export async function knownCopyOf(workspace) {
  const texts = [];
  for (const folder of ['content_source', 'html_design', 'migration']) {
    const root = path.join(workspace, 'build_resources', folder);
    if (!(await exists(root))) continue;
    for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !/\.(md|html|txt|json)$/i.test(entry.name)) continue;
      const text = await readFile(path.join(entry.parentPath ?? entry.path, entry.name), 'utf8');
      texts.push(folder === 'html_design' && /\.html$/i.test(entry.name) ? visibleText(text) : text);
    }
  }
  return texts.join('\n').toLowerCase();
}

// Hosts a live site keeps for itself, never for visitors: a link there is the source's own mistake (deltasite's
// Sponsor Hub links stg.deltasite.example) and must not be copied into the build.
const NON_PUBLIC_HOST = /^(stg|staging|stage|dev|develop|test|uat|qa|preview|beta)[.-]/i;

/** The source site's domain without `www.`, so its subdomains (europe., stg.) count as the source too. */
export function sourceDomain(spec) {
  try {
    return new URL(spec.sourceUrl).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

const decoded = (value) => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};
const pathKey = (value) => decoded(String(value ?? '')).replace(/\/+$/, '').toLowerCase() || '/';

/**
 * Links in a rendered page that point back at the source website instead of the build: a staging host of the
 * source, or a source page the build has its own route for (`builtPaths`: lower-cased path -> channel code name).
 * A source page the build does not have stays an honest external link and is not reported.
 */
export function sourceLinkProblems(html, domain, builtPaths) {
  if (!domain) return [];
  const problems = new Set();
  for (const href of hrefs(html)) {
    let url;
    try {
      url = new URL(href);
    } catch {
      continue;
    }
    const host = url.hostname.toLowerCase();
    if (!/^https?:$/.test(url.protocol) || (host !== domain && !host.endsWith(`.${domain}`))) continue;
    if (NON_PUBLIC_HOST.test(host)) {
      problems.add(`${href} points at the source's non-public host ${host}`);
      continue;
    }
    const own = builtPaths.get(pathKey(url.pathname));
    if (own !== undefined) problems.add(`${href} points at the live site, but the build serves that page on ${own}`);
  }
  return [...problems];
}

/** Every published route x language row of one channel, with its absolute URL. */
function rowsOf(spec, channel) {
  const rows = [];
  for (const route of spec.routes ?? []) {
    if (route.channel !== channel.codeName) continue;
    for (const [culture, variant] of Object.entries(route.variants ?? {})) {
      rows.push({ route, culture, variant, url: joinUrl(channel.origin, variant.path), channel });
    }
  }
  return rows;
}

function originsOf(spec) {
  const missing = (spec.channels ?? []).filter((channel) => !channel.origin);
  if (missing.length > 0) {
    throw new Error(
      `channels[].origin is missing for ${missing.map((c) => c.codeName).join(', ')}. The smoke gate reads stage-spec.resolved.json, which the harness writes with the reserved ports filled in.`,
    );
  }
  return spec.channels ?? [];
}

const checks = [
  {
    id: 'routes',
    requirement: 'Every route answers 200 with its own title, its declared language and a canonical link',
    async run(ctx) {
      const problems = [];
      for (const channel of originsOf(ctx.spec)) {
        const rows = rowsOf(ctx.spec, channel).filter((row) => !row.route.container);
        const responses = await getAll(rows.map((row) => row.url));
        const titlesByLanguage = new Map();
        for (let i = 0; i < rows.length; i += 1) {
          const { route, culture, url, variant } = rows[i];
          const response = responses[i];
          const where = `${channel.codeName} ${culture} ${route.routeKey} (${url})`;
          if (response.status !== 200) {
            problems.push(`${where}: HTTP ${response.status}${response.error ? ` — ${response.error}` : ''}`);
            continue;
          }
          if (looksLikeErrorPage(response.body)) {
            problems.push(`${where}: the response is an ASP.NET error page, not a rendered route`);
            continue;
          }
          const pageTitle = title(response.body);
          if (!pageTitle) problems.push(`${where}: empty or missing <title>`);
          const lang = htmlLang(response.body);
          if (!lang) {
            problems.push(`${where}: no lang attribute on <html>`);
          } else if (lang.toLowerCase() !== culture.toLowerCase() && lang.toLowerCase() !== culture.split('-')[0].toLowerCase()) {
            problems.push(`${where}: <html lang="${lang}"> but the variant is ${culture} — the request was served in another language (fallback answers 200)`);
          }
          if (!canonical(response.body)) problems.push(`${where}: no canonical link`);
          const key = `${channel.codeName}|${culture}`;
          const seen = titlesByLanguage.get(key) ?? new Map();
          if (pageTitle) {
            // Two routes may share a title only when the spec gives both that title: the source site did (a migrated
            // site's thank-you pages), so the build reproduces it rather than inventing a difference.
            const other = seen.get(pageTitle);
            if (other && other.specTitle !== variant.title) {
              problems.push(`${where}: <title> "${pageTitle}" is also used by ${other.routeKey}`);
            } else if (!other) {
              seen.set(pageTitle, { routeKey: route.routeKey, specTitle: variant.title });
            }
          }
          titlesByLanguage.set(key, seen);
        }
      }
      if (problems.length === 0) return [];
      return [report(ctx, 'routes', 'Every route answers 200 with its own title, its declared language and a canonical link', shorten(problems, 20))];
    },
  },
  {
    id: 'placeholders',
    requirement: 'No route renders a resource key, template token or placeholder where copy belongs',
    async run(ctx) {
      const problems = [];
      const knownCopy = await knownCopyOf(ctx.workspace);
      for (const channel of originsOf(ctx.spec)) {
        const rows = rowsOf(ctx.spec, channel).filter((row) => !row.route.container);
        const responses = await getAll(rows.map((row) => row.url));
        for (let i = 0; i < rows.length; i += 1) {
          const { route, culture, url } = rows[i];
          const response = responses[i];
          if (response.status !== 200) continue;
          const hits = placeholderTokens(response.body, knownCopy);
          if (hits.length > 0) problems.push(`${channel.codeName} ${culture} ${route.routeKey} (${url}): ${hits.join(', ')}`);
        }
      }
      if (problems.length === 0) return [];
      return [report(ctx, 'placeholders', 'No route renders a resource key, template token or placeholder where copy belongs', shorten(problems, 20))];
    },
  },
  {
    id: 'sourceLinks',
    requirement: 'No page links back to the source website for a page the build serves, or to its staging host',
    async run(ctx) {
      const domain = sourceDomain(ctx.spec);
      const channels = originsOf(ctx.spec);
      const builtPaths = new Map();
      for (const channel of channels) {
        for (const row of rowsOf(ctx.spec, channel)) {
          if (!row.route.container && !builtPaths.has(pathKey(row.variant.path))) builtPaths.set(pathKey(row.variant.path), `${channel.codeName} ${row.variant.path}`);
        }
      }
      const problems = [];
      for (const channel of channels) {
        const rows = rowsOf(ctx.spec, channel).filter((row) => !row.route.container);
        const responses = await getAll(rows.map((row) => row.url));
        for (let i = 0; i < rows.length; i += 1) {
          if (responses[i].status !== 200) continue;
          for (const problem of sourceLinkProblems(responses[i].body, domain, builtPaths)) {
            problems.push(`${channel.codeName} ${rows[i].route.routeKey} (${rows[i].url}): ${problem}`);
          }
        }
      }
      if (problems.length === 0) return [];
      return [report(ctx, 'sourceLinks', 'No page links back to the source website for a page the build serves, or to its staging host', shorten(problems, 20))];
    },
  },
  {
    id: 'robots',
    requirement: 'Every origin serves robots.txt naming a sitemap that resolves',
    async run(ctx) {
      const problems = [];
      for (const channel of originsOf(ctx.spec)) {
        const response = await get(joinUrl(channel.origin, '/robots.txt'));
        if (response.status !== 200) {
          problems.push(`${channel.codeName}: /robots.txt returned HTTP ${response.status}`);
          continue;
        }
        const sitemaps = robotsSitemaps(response.body);
        if (sitemaps.length === 0) {
          problems.push(`${channel.codeName}: /robots.txt has no "Sitemap:" line`);
          continue;
        }
        for (const sitemap of sitemaps) {
          const probe = await get(sitemap);
          if (probe.status !== 200) problems.push(`${channel.codeName}: robots.txt names ${sitemap}, which returned HTTP ${probe.status}`);
        }
      }
      if (problems.length === 0) return [];
      return [report(ctx, 'robots', 'Every origin serves robots.txt naming a sitemap that resolves', shorten(problems))];
    },
  },
  {
    id: 'sitemap',
    requirement: 'Each sitemap lists exactly the routes that belong in it, and every location resolves',
    async run(ctx) {
      const problems = [];
      for (const channel of originsOf(ctx.spec)) {
        const response = await get(joinUrl(channel.origin, '/sitemap.xml'));
        if (response.status !== 200) {
          problems.push(`${channel.codeName}: /sitemap.xml returned HTTP ${response.status}`);
          continue;
        }
        const locations = sitemapLocations(response.body);
        const expected = rowsOf(ctx.spec, channel)
          .filter((row) => row.route.inSitemap && !row.route.container)
          .map((row) => row.url);
        const normalised = (url) => url.replace(/\/+$/, '').toLowerCase();
        const found = new Set(locations.map(normalised));
        const wanted = new Set(expected.map(normalised));
        const missing = [...wanted].filter((url) => !found.has(url));
        const extra = [...found].filter((url) => !wanted.has(url));
        if (locations.length !== expected.length) {
          problems.push(`${channel.codeName}: sitemap lists ${locations.length} locations, the route table has ${expected.length} in-sitemap variants`);
        }
        if (missing.length > 0) problems.push(`${channel.codeName}: missing from the sitemap — ${missing.slice(0, 8).join(', ')}`);
        if (extra.length > 0) problems.push(`${channel.codeName}: in the sitemap but not in the route table — ${extra.slice(0, 8).join(', ')}`);
        const probes = await getAll(locations.slice(0, 200));
        for (let i = 0; i < probes.length; i += 1) {
          if (probes[i].status !== 200) problems.push(`${channel.codeName}: sitemap location ${locations[i]} returned HTTP ${probes[i].status}`);
        }
      }
      if (problems.length === 0) return [];
      return [report(ctx, 'sitemap', 'Each sitemap lists exactly the routes that belong in it, and every location resolves', shorten(problems, 20))];
    },
  },
  {
    id: 'channelIsolation',
    requirement: "Every route of one channel returns 404 on another channel's origin",
    async run(ctx) {
      const channels = originsOf(ctx.spec);
      if (channels.length < 2) return [];
      const problems = [];
      for (const channel of channels) {
        // A path this channel serves itself is not foreign to it: both channels answer `/` with their own home
        // (deltasite stage 04 was blocked on exactly that), and a shared path is the channel's own page.
        const own = new Set(rowsOf(ctx.spec, channel).map((row) => String(row.variant.path).toLowerCase()));
        const foreign = channels
          .filter((other) => other.codeName !== channel.codeName)
          .flatMap((other) => rowsOf(ctx.spec, other))
          .filter((row) => !row.route.container && !own.has(String(row.variant.path).toLowerCase()));
        const sample = foreign.slice(0, 25);
        const responses = await getAll(sample.map((row) => joinUrl(channel.origin, row.variant.path)));
        for (let i = 0; i < sample.length; i += 1) {
          if (responses[i].status !== 404) {
            problems.push(
              `${sample[i].route.routeKey} belongs to ${sample[i].channel.codeName} but ${joinUrl(channel.origin, sample[i].variant.path)} returned HTTP ${responses[i].status}`,
            );
          }
        }
      }
      if (problems.length === 0) return [];
      return [report(ctx, 'channelIsolation', "Every route of one channel returns 404 on another channel's origin", shorten(problems))];
    },
  },
  {
    id: 'searchSmoke',
    requirement: 'The search page answers with results for every seed term and resolves its hrefs',
    async run(ctx) {
      const search = ctx.spec.search;
      if (!search?.enabled) return [];
      const problems = [];
      for (const page of searchPages(ctx.spec)) {
        const { channel, culture } = page;
        for (const term of search.seedTerms ?? []) {
          const url = `${page.url}?q=${encodeURIComponent(term)}`;
          const response = await get(url);
          if (response.status !== 200) {
            problems.push(`${channel.codeName} ${culture}: ${url} returned HTTP ${response.status}`);
            continue;
          }
          const count = resultCount(response.body);
          if (count === 0) problems.push(`${channel.codeName} ${culture}: seed term "${term}" returned no results (${url})`);
          const tildes = hrefs(response.body).filter((href) => href.includes('~/'));
          if (tildes.length > 0) {
            problems.push(`${channel.codeName} ${culture}: result hrefs carry the platform's tilde form — ${tildes.slice(0, 3).join(', ')}`);
          }
        }
      }
      if (problems.length === 0) return [];
      return [report(ctx, 'searchSmoke', 'The search page answers with results for every seed term and resolves its hrefs', shorten(problems))];
    },
  },
];

/**
 * How many results a search page says it found.
 *
 * The results container carries `data-search-results="<total>"` and each result carries
 * `data-search-result`; the stage-05 prompt requires both, so that this gate and the Playwright suite
 * can count results without parsing the design's markup. Falling back to counting the marked results
 * keeps the check honest if only the per-result marker is present.
 */
export function resultCount(html) {
  const total = /data-search-results\s*=\s*["'](\d+)["']/i.exec(html);
  if (total) return Number.parseInt(total[1], 10);
  const marked = html.match(/data-search-result\b/gi);
  return marked ? marked.length : 0;
}

export { checks, GATE };

if (isMain(import.meta.url)) {
  await main({ gate: GATE, checks });
}
