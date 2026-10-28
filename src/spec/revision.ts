// Add-RevisionRoute (POC scripts/modules/workspace.psm1): adds the pages a revision brief declares to a stage spec,
// with the expected counts the ci-xml gate asserts. A revision that adds a page (deltasite 04: Europe's "Register
// your interest") otherwise fails the page count fixed at ingest, and the fix pass would delete the page to pass.
import { readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';

import { isPlainObject, parseJson, psArray, psEquals, psInt, psString, psTruthy, toPsJson } from '../core/json.ts';

const REVISE_ROUTES = /```json[ \t]+revise-routes[ \t]*\r?\n(?<body>[\s\S]*?)```/;
const REQUIRED = ['channel', 'routeKey', 'path', 'title', 'archetype', 'pageType', 'template'];

export interface AddRevisionRouteOptions {
  /** Line ending of the rewritten spec, default the platform's. */
  eol?: string;
}

/**
 * ConvertTo-RouteFlag (POC af8653b): a flag a brief may write as a boolean or as the string "true" or "false". Before
 * it, "false" was a truthy string and the page went into the sitemap (D-03).
 */
function routeFlag(value: unknown, fallback: boolean): boolean {
  if (value === null || value === undefined) return fallback;
  if (typeof value === 'string') {
    const text = value.trim().toLowerCase();
    if (text === 'true' || text === 'false') return text === 'true';
    throw new Error(`'${value}' is not a boolean; write true or false.`);
  }
  return psTruthy(value);
}

/**
 * The brief declares new pages in a fenced block tagged `json revise-routes`: an array of { channel, routeKey, path,
 * title, archetype, pageType, template, parentRouteKey?, sourceUrl?, culture?, inSitemap?, menuPath? }. A route whose
 * channel and key already exist (without regard to case) is skipped. Returns the added route keys; the spec file is
 * rewritten whenever the brief has the block.
 */
export async function addRevisionRoute(specPath: string, brief: string, options: AddRevisionRouteOptions = {}): Promise<string[]> {
  const match = REVISE_ROUTES.exec(brief);
  if (!match) return [];
  const declared = psArray(parseJson(match.groups!.body, { preserveNumbers: true }));
  const spec = parseJson((await readFile(specPath, 'utf8')).replace(/^﻿/, ''), { preserveNumbers: true }) as Record<string, unknown>;

  const routes = psArray(spec.routes).slice();
  if (!psTruthy(spec.expected)) spec.expected = {};
  const expected = spec.expected as Record<string, unknown>;
  for (const key of ['pageItemsPerChannel', 'routesPerChannelLanguage']) {
    if (!psTruthy(expected[key])) expected[key] = {};
  }

  const added: string[] = [];
  for (const raw of declared) {
    const entry = (isPlainObject(raw) ? raw : {}) as Record<string, unknown>;
    for (const required of REQUIRED) {
      if (!psTruthy(entry[required])) {
        throw new Error(`A revise-routes entry lacks '${required}': ${toPsJson(raw, { compress: true })}`);
      }
    }
    const exists = routes.some((route) => isPlainObject(route) && psEquals(route.channel, entry.channel) && psEquals(route.routeKey, entry.routeKey));
    if (exists) continue;

    const culture = psTruthy(entry.culture) ? psString(entry.culture) : psString(spec.primaryLanguage);
    const variant: Record<string, unknown> = {
      path: entry.path,
      slug: psString(entry.path).split('/').filter((part) => part.length > 0).at(-1) ?? null,
      title: entry.title,
      source: 'new',
    };
    if (psTruthy(entry.sourceUrl)) variant.sourceUrl = entry.sourceUrl;
    routes.push({
      routeKey: entry.routeKey,
      channel: entry.channel,
      archetype: entry.archetype,
      pageType: entry.pageType,
      template: entry.template,
      parentRouteKey: entry.parentRouteKey ?? null,
      container: false,
      inSitemap: routeFlag(entry.inSitemap, true),
      navOrder: 0,
      // An entry without a menu path gets [] (POC af8653b; it wrote [null] before, D-03).
      menuPath: psArray(entry.menuPath).filter((segment) => segment !== null && segment !== undefined),
      variants: { [culture]: variant },
    });

    const channel = psString(entry.channel);
    const pages = expected.pageItemsPerChannel as Record<string, unknown>;
    pages[channel] = psInt(pages[channel]) + 1;
    const perLanguage = expected.routesPerChannelLanguage as Record<string, unknown>;
    const languageKey = `${channel}:${culture}`;
    perLanguage[languageKey] = psInt(perLanguage[languageKey]) + 1;
    added.push(psString(entry.routeKey));
  }
  spec.routes = routes;

  const eol = options.eol ?? os.EOL;
  await writeFile(specPath, toPsJson(spec, { eol }) + eol, 'utf8');
  return added;
}
