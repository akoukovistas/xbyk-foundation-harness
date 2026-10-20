#!/usr/bin/env node
// Stage 05's own gate: search works, and works the way an index-per-channel-per-language topology is
// supposed to. The smoke gate already proved the page answers; this one proves the index behind it is
// real — a seed term finds something, a nonsense term finds nothing rather than everything, one
// language's index never answers another's query, and the error state is a state and not a 500.
//
//   node verify/gates/search.mjs --spec <stage-spec.resolved.json> --workspace <path> --out <gate.json>

import { main, isMain, finding, requirementFor, severityFor } from './lib/gate.mjs';
import { shorten } from './lib/fs.mjs';
import { get, joinUrl } from './lib/http.mjs';
import { hrefs, htmlLang, looksLikeErrorPage, visibleText } from './lib/html.mjs';
import { resultCount } from './smoke.mjs';
import { searchPages } from './lib/search-pages.mjs';

const GATE = 'search';

/** A term no site indexes. Deliberately not a word in any language the builder might have translated. */
const NONSENSE_TERM = 'qzzxwvfjkl';

function report(ctx, checkId, sentence, evidence, { severity = null } = {}) {
  return finding({
    requirement: requirementFor(ctx.spec, GATE, checkId, sentence),
    severity: severity ?? severityFor(ctx.spec, GATE, checkId),
    evidence,
    reproduce: `node verify/gates/search.mjs --only ${checkId} --spec <spec> --workspace <workspace>`,
  });
}

function query(url, term) {
  return `${url}?q=${encodeURIComponent(term)}`;
}

const checks = [
  {
    id: 'seedTerms',
    requirement: 'Every seed term returns at least one hit on every channel and language',
    async run(ctx) {
      if (!ctx.spec.search?.enabled) return [];
      const pages = searchPages(ctx.spec);
      if (pages.length === 0) {
        return [report(ctx, 'seedTerms', 'Search is served on a channel', 'search.enabled is true but no channel has an origin to query.')];
      }
      const problems = [];
      for (const page of pages) {
        for (const term of ctx.spec.search.seedTerms ?? []) {
          const response = await get(query(page.url, term));
          if (response.status !== 200) {
            problems.push(`${page.channel.codeName} ${page.culture}: "${term}" returned HTTP ${response.status}`);
            continue;
          }
          if (resultCount(response.body) === 0) {
            problems.push(`${page.channel.codeName} ${page.culture}: "${term}" returned no results. The index exists but holds nothing this query reaches.`);
          }
        }
      }
      if (problems.length === 0) return [];
      return [report(ctx, 'seedTerms', 'Every seed term returns at least one hit on every channel and language', shorten(problems))];
    },
  },
  {
    id: 'negativeControl',
    requirement: 'A nonsense query returns the zero-result state, not an error and not everything',
    async run(ctx) {
      if (!ctx.spec.search?.enabled) return [];
      const problems = [];
      for (const page of searchPages(ctx.spec)) {
        const response = await get(query(page.url, NONSENSE_TERM));
        if (response.status !== 200) {
          problems.push(`${page.channel.codeName} ${page.culture}: nonsense query returned HTTP ${response.status} — the zero-result state is a state, not an error`);
          continue;
        }
        if (looksLikeErrorPage(response.body)) {
          problems.push(`${page.channel.codeName} ${page.culture}: nonsense query rendered an ASP.NET error page`);
          continue;
        }
        const count = resultCount(response.body);
        if (count > 0) {
          problems.push(
            `${page.channel.codeName} ${page.culture}: nonsense query "${NONSENSE_TERM}" returned ${count} results — the query is not filtering, so a seed term proves nothing`,
          );
        }
      }
      if (problems.length === 0) return [];
      return [report(ctx, 'negativeControl', 'A nonsense query returns the zero-result state, not an error and not everything', shorten(problems))];
    },
  },
  {
    id: 'resolvedHrefs',
    requirement: 'No search result href carries the platform tilde form',
    async run(ctx) {
      if (!ctx.spec.search?.enabled) return [];
      const problems = [];
      for (const page of searchPages(ctx.spec)) {
        const term = (ctx.spec.search.seedTerms ?? [])[0];
        if (!term) continue;
        const response = await get(query(page.url, term));
        if (response.status !== 200) continue;
        const tildes = hrefs(response.body).filter((href) => href.includes('~/'));
        if (tildes.length > 0) {
          problems.push(
            `${page.channel.codeName} ${page.culture}: ${tildes.length} href(s) contain "~/" — the index's default URL field is the platform's relative tilde path, and composing it yields https://host~/about. Examples: ${tildes.slice(0, 3).join(', ')}`,
          );
        }
      }
      if (problems.length === 0) return [];
      return [report(ctx, 'resolvedHrefs', 'No search result href carries the platform tilde form', shorten(problems))];
    },
  },
  {
    id: 'languageIsolation',
    requirement: 'A query is answered by its own language index and no other',
    async run(ctx) {
      if (!ctx.spec.search?.enabled) return [];
      const pages = searchPages(ctx.spec);
      const problems = [];
      for (const page of pages) {
        const term = (ctx.spec.search.seedTerms ?? [])[0];
        if (!term) continue;
        const response = await get(query(page.url, term));
        if (response.status !== 200) continue;
        const lang = htmlLang(response.body);
        if (lang && lang.toLowerCase() !== page.culture.toLowerCase() && lang.toLowerCase() !== page.culture.split('-')[0].toLowerCase()) {
          problems.push(`${page.channel.codeName} ${page.culture}: the results page declares lang="${lang}" — the request was served in another language`);
        }
        const foreignOrigins = (ctx.spec.channels ?? [])
          .filter((channel) => channel.codeName !== page.channel.codeName)
          .map((channel) => channel.origin)
          .filter(Boolean);
        const leaked = hrefs(response.body).filter((href) => foreignOrigins.some((origin) => href.startsWith(origin)));
        if (leaked.length > 0) {
          problems.push(`${page.channel.codeName} ${page.culture}: results link to another channel's origin — ${leaked.slice(0, 3).join(', ')}`);
        }
      }
      if (problems.length === 0) return [];
      return [report(ctx, 'languageIsolation', 'A query is answered by its own language index and no other', shorten(problems))];
    },
  },
  {
    id: 'emptyQuery',
    requirement: 'The search page renders without a query and says what it is for',
    async run(ctx) {
      if (!ctx.spec.search?.enabled) return [];
      const problems = [];
      for (const page of searchPages(ctx.spec)) {
        const response = await get(page.url);
        if (response.status !== 200) {
          problems.push(`${page.channel.codeName} ${page.culture}: ${page.url} returned HTTP ${response.status} with no query`);
          continue;
        }
        if (looksLikeErrorPage(response.body)) {
          problems.push(`${page.channel.codeName} ${page.culture}: the search page with no query rendered an ASP.NET error page`);
          continue;
        }
        if (visibleText(response.body).length < 40) {
          problems.push(`${page.channel.codeName} ${page.culture}: the search page with no query renders almost no text`);
        }
      }
      if (problems.length === 0) return [];
      return [report(ctx, 'emptyQuery', 'The search page renders without a query and says what it is for', shorten(problems), { severity: 'minor' })];
    },
  },
];

export { checks, GATE, NONSENSE_TERM };

if (isMain(import.meta.url)) {
  await main({ gate: GATE, checks });
}
