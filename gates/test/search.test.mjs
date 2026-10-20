import assert from 'node:assert/strict';
import { test } from 'node:test';

import { runGate } from '../lib/gate.mjs';
import { checks, GATE, NONSENSE_TERM } from '../search.mjs';
import { workspace, spec, writeSpec, argv, evidenceOf } from './helpers/fixture.mjs';
import { serveAll } from './helpers/fake-site.mjs';

/** The stage-02 fixture with the search route and the search block stage 05 adds. */
async function searchSpec() {
  const value = await spec();
  value.stageId = '05-integrations';
  value.stageNumber = '05';
  value.search = { enabled: true, scope: 'all-pages', seedTerms: ['spring', 'contact'] };
  value.routes.push({
    routeKey: 'search',
    archetype: 'search',
    channel: 'AcmeWeb',
    pageType: 'Acme.StandardContentPage',
    template: 'Acme.Templates.Inner',
    parentRouteKey: 'home',
    navOrder: 9,
    inSitemap: false,
    container: false,
    variants: {
      'en-US': { path: '/search', title: 'Search' },
      'cs-CZ': { path: '/cs/hledani', title: 'Hledání' },
      'de-DE': { path: '/de/suche', title: 'Suche' },
    },
  });
  return value;
}

async function run(specValue, extra = []) {
  const dir = await workspace();
  const specPath = await writeSpec(specValue);
  return runGate({ gate: GATE, checks, argv: argv(specPath, dir, extra) });
}

test('a working search passes every check', async () => {
  const specValue = await searchSpec();
  const site = await serveAll(specValue);
  try {
    const { result, exitCode } = await run(specValue);
    assert.deepEqual(result.findings, [], evidenceOf(result));
    assert.equal(exitCode, 0);
  } finally {
    await site.close();
  }
});

test('a seed term that finds nothing is a blocker', async () => {
  const specValue = await searchSpec();
  specValue.search.seedTerms = ['spring', 'nothing-like-this-word'];
  const site = await serveAll(specValue);
  try {
    const { result, exitCode } = await run(specValue, ['--only', 'seedTerms']);
    assert.equal(exitCode, 1);
    assert.match(result.findings[0].evidence, /"nothing-like-this-word" returned no results/);
  } finally {
    await site.close();
  }
});

test('a nonsense term that returns results means the query filters nothing', async () => {
  const specValue = await searchSpec();
  const site = await serveAll(specValue, (state) => {
    state.searchHits = 12;
  });
  try {
    const { result, exitCode } = await run(specValue, ['--only', 'negativeControl']);
    assert.equal(exitCode, 1);
    assert.match(result.findings[0].evidence, new RegExp(`nonsense query "${NONSENSE_TERM}" returned 12 results`));
  } finally {
    await site.close();
  }
});

test('a tilde in a result href is a blocker', async () => {
  const specValue = await searchSpec();
  const site = await serveAll(specValue);
  try {
    const page = site.sites[0].pages.get('/search');
    site.sites[0].pages.set('/search', (url, response) => {
      let captured = '';
      page(url, {
        writeHead() {},
        end(body) {
          captured = body;
        },
      });
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(captured.replace(/href="\//g, 'href="~/'));
    });
    const { result, exitCode } = await run(specValue, ['--only', 'resolvedHrefs']);
    assert.equal(exitCode, 1);
    assert.match(result.findings[0].evidence, /https:\/\/host~\/about/);
  } finally {
    await site.close();
  }
});

test('a results page served in the wrong language is a blocker', async () => {
  const specValue = await searchSpec();
  const site = await serveAll(specValue);
  try {
    site.sites[0].pages.set('/cs/hledani', {
      status: 200,
      body: '<!doctype html><html lang="en-US"><head><title>Search</title></head><body><div data-search-results="3"></div></body></html>',
    });
    const { result, exitCode } = await run(specValue, ['--only', 'languageIsolation']);
    assert.equal(exitCode, 1);
    assert.match(result.findings[0].evidence, /declares lang="en-US"/);
  } finally {
    await site.close();
  }
});

test('a search page that renders nothing without a query is a warning', async () => {
  const specValue = await searchSpec();
  const site = await serveAll(specValue);
  try {
    site.sites[0].pages.set('/search', { status: 200, body: '<html lang="en-US"><head><title>S</title></head><body></body></html>' });
    const { result, exitCode } = await run(specValue, ['--only', 'emptyQuery']);
    assert.equal(exitCode, 0);
    assert.equal(result.findings[0].severity, 'minor');
  } finally {
    await site.close();
  }
});

test('a spec whose search is enabled but declares no search route is checked at /search', async () => {
  // associationsite and councilsite: stage 05 built /search as its prompt asks, but the route table had no search route.
  const specValue = await searchSpec();
  const declared = specValue.routes.find((route) => route.archetype === 'search');
  specValue.routes = specValue.routes.filter((route) => route.archetype !== 'search');
  const site = await serveAll(specValue);
  try {
    site.sites[0].pages.set('/search', site.sites[0].pages.get(declared.variants[specValue.primaryLanguage].path) ?? { status: 404, body: '' });
    const { result } = await run(specValue, ['--only', 'seedTerms']);
    assert.doesNotMatch(evidenceOf(result), /no route has archetype/);
  } finally {
    await site.close();
  }
});

test('every check is skipped when the stage has no search', async () => {
  const specValue = await spec();
  const site = await serveAll(specValue);
  try {
    const { result, exitCode } = await run(specValue);
    assert.deepEqual(result.findings, []);
    assert.equal(exitCode, 0);
  } finally {
    await site.close();
  }
});
