import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';

import { runGate } from '../lib/gate.mjs';
import { checks, GATE, resultCount, placeholderTokens, knownCopyOf, sourceLinkProblems } from '../smoke.mjs';
import { workspace, spec, writeSpec, argv, evidenceOf } from './helpers/fixture.mjs';
import { serveAll } from './helpers/fake-site.mjs';

async function run(specValue, extra = []) {
  const dir = await workspace();
  const specPath = await writeSpec(specValue);
  return runGate({ gate: GATE, checks, argv: argv(specPath, dir, extra) });
}

test('a site that serves every route correctly passes', async () => {
  const specValue = await spec();
  const site = await serveAll(specValue);
  try {
    const { result, exitCode } = await run(specValue);
    assert.deepEqual(result.findings, [], evidenceOf(result));
    assert.equal(exitCode, 0);
  } finally {
    await site.close();
  }
});

test('a route that 404s is a blocker naming the URL', async () => {
  const specValue = await spec();
  const site = await serveAll(specValue, (state) => state.pages.delete('/about'));
  try {
    const { result, exitCode } = await run(specValue, ['--only', 'routes']);
    assert.equal(exitCode, 1);
    assert.equal(result.findings[0].requirement, 'A-02-13');
    assert.match(result.findings[0].evidence, /about \(http:\/\/127\.0\.0\.1:\d+\/about\): HTTP 404/);
  } finally {
    await site.close();
  }
});

test('a page served in the wrong language is a blocker even though it answers 200', async () => {
  const specValue = await spec();
  const site = await serveAll(specValue, (state) => {
    const page = state.pages.get('/cs/o-nas');
    if (page) state.pages.set('/cs/o-nas', { ...page, body: page.body.replace('lang="cs-CZ"', 'lang="en-US"') });
  });
  try {
    const { result, exitCode } = await run(specValue, ['--only', 'routes']);
    assert.equal(exitCode, 1);
    assert.match(result.findings[0].evidence, /but the variant is cs-CZ — the request was served in another language/);
  } finally {
    await site.close();
  }
});

test('two routes sharing a title is a blocker', async () => {
  const specValue = await spec();
  const site = await serveAll(specValue, (state) => {
    const page = state.pages.get('/contact');
    if (page) state.pages.set('/contact', { ...page, body: page.body.replace(/<title>[^<]*<\/title>/, '<title>About Acme</title>') });
  });
  try {
    const { result } = await run(specValue, ['--only', 'routes']);
    assert.match(evidenceOf(result), /<title> "About Acme" is also used by about/);
  } finally {
    await site.close();
  }
});

test('two routes may share a title when the spec gives both that title, as a migrated source did', async () => {
  const specValue = await spec();
  for (const route of specValue.routes) {
    for (const variant of Object.values(route.variants)) if (variant.path === '/contact' || variant.path === '/about') variant.title = 'Thank you';
  }
  const site = await serveAll(specValue, (state) => {
    for (const key of ['/contact', '/about']) {
      const page = state.pages.get(key);
      if (page) state.pages.set(key, { ...page, body: page.body.replace(/<title>[^<]*<\/title>/, '<title>Thank you | Acme</title>') });
    }
  });
  try {
    const { result } = await run(specValue, ['--only', 'routes']);
    assert.doesNotMatch(evidenceOf(result), /is also used by/);
  } finally {
    await site.close();
  }
});

test('a missing canonical link is a blocker', async () => {
  const specValue = await spec();
  const site = await serveAll(specValue, (state) => {
    const page = state.pages.get('/contact');
    if (page) state.pages.set('/contact', { ...page, body: page.body.replace(/<link rel="canonical"[^>]*>/, '') });
  });
  try {
    const { result } = await run(specValue, ['--only', 'routes']);
    assert.match(evidenceOf(result), /no canonical link/);
  } finally {
    await site.close();
  }
});

test('robots.txt without a Sitemap line is a blocker', async () => {
  const specValue = await spec();
  const site = await serveAll(specValue, (state) => {
    state.pages.set('/robots.txt', { status: 200, contentType: 'text/plain', body: 'User-agent: *\nAllow: /\n' });
  });
  try {
    const { result, exitCode } = await run(specValue, ['--only', 'robots']);
    assert.equal(exitCode, 1);
    assert.equal(result.findings[0].requirement, 'A-02-14');
    assert.match(result.findings[0].evidence, /no "Sitemap:" line/);
  } finally {
    await site.close();
  }
});

test('a sitemap that lists a container page is a blocker', async () => {
  const specValue = await spec();
  const site = await serveAll(specValue, (state) => {
    const current = state.pages.get('/sitemap.xml');
    state.pages.set('/sitemap.xml', {
      ...current,
      body: current.body.replace('</urlset>', `  <url><loc>${state.origin}/news</loc></url>\n</urlset>`),
    });
  });
  try {
    const { result, exitCode } = await run(specValue, ['--only', 'sitemap']);
    assert.equal(exitCode, 1);
    assert.equal(result.findings[0].requirement, 'A-02-15');
    assert.match(result.findings[0].evidence, /in the sitemap but not in the route table/);
  } finally {
    await site.close();
  }
});

test('the isolation check is skipped with one channel and enforced with two', async () => {
  const single = await spec();
  const singleSite = await serveAll(single);
  try {
    const { result } = await run(single, ['--only', 'channelIsolation']);
    assert.deepEqual(result.findings, []);
  } finally {
    await singleSite.close();
  }

  const twoChannels = await spec();
  twoChannels.channels.push({
    codeName: 'AcmeDe',
    displayName: 'Acme Germany',
    portRole: 'secondary',
    origin: 'http://127.0.0.1:1',
    primaryLanguage: 'de-DE',
    languages: ['de-DE'],
  });
  twoChannels.routes.push({
    routeKey: 'home',
    archetype: 'home',
    channel: 'AcmeDe',
    pageType: 'Acme.StandardContentPage',
    inSitemap: true,
    container: false,
    variants: { 'de-DE': { path: '/', title: 'Acme Deutschland' } },
  });
  twoChannels.routes.push({
    routeKey: 'nur-de',
    archetype: 'inner',
    channel: 'AcmeDe',
    pageType: 'Acme.StandardContentPage',
    inSitemap: true,
    container: false,
    variants: { 'de-DE': { path: '/nur-de', title: 'Nur in Deutschland' } },
  });
  // Every channel serves `/` as its own home page; that is not a leak (deltasite stage 04 was blocked on it).
  const bothSites = await serveAll(twoChannels);
  try {
    const { result, exitCode } = await run(twoChannels, ['--only', 'channelIsolation']);
    assert.deepEqual(result.findings, [], evidenceOf(result));
    assert.equal(exitCode, 0);
  } finally {
    await bothSites.close();
  }

  // A path only the other channel owns, answered with a 200, is a leak.
  const leaking = await serveAll(twoChannels, (state) => {
    if (state.channel.codeName === 'AcmeWeb') state.pages.set('/nur-de', { status: 200, body: '<!doctype html><title>leak</title>' });
  });
  try {
    const { result, exitCode } = await run(twoChannels, ['--only', 'channelIsolation']);
    assert.equal(exitCode, 1);
    assert.match(evidenceOf(result), /nur-de belongs to AcmeDe but http:\/\/127\.0\.0\.1:\d+\/nur-de returned HTTP 200/);
  } finally {
    await leaking.close();
  }
});

test('the search smoke check is skipped when the stage has no search', async () => {
  const specValue = await spec();
  const site = await serveAll(specValue);
  try {
    const { result } = await run(specValue, ['--only', 'searchSmoke']);
    assert.deepEqual(result.findings, []);
  } finally {
    await site.close();
  }
});

test('a resource key or template token in the visible text is a blocker naming the tokens', async () => {
  const specValue = await spec();
  const site = await serveAll(specValue, (state) => {
    const page = state.pages.get('/contact');
    if (page) {
      state.pages.set('/contact', {
        ...page,
        body: page.body.replace(
          '<footer>footer</footer>',
          '<footer><p>Footer.Address</p><button>Theme.SwitchToDark</button><span>{{ brand }}</span>'
            + '<pre>Microsoft.Extensions.Logging</pre><p>Built on ASP.NET</p></footer>',
        ),
      });
    }
  });
  try {
    const { result, exitCode } = await run(specValue, ['--only', 'placeholders']);
    assert.equal(exitCode, 1);
    assert.equal(result.findings.length, 1);
    assert.match(result.findings[0].evidence, /contact \(http:\/\/127\.0\.0\.1:\d+\/contact\): \{\{ brand \}\}, Footer\.Address, Theme\.SwitchToDark/);
    assert.doesNotMatch(result.findings[0].evidence, /Microsoft\.Extensions|ASP\.NET/);
  } finally {
    await site.close();
  }
});

test('placeholderTokens skips code blocks, known product names and the source site\'s own dotted names', () => {
  const html = '<main><h1>Site.Name</h1><p>Install Kentico.Xperience.Admin first.</p><code>Program.Main</code>'
    + '<p>{$ Footer.Label $} and [object Object] and ASP.NET</p><p>Version 1.2.3 of St. Louis</p></main>';
  assert.deepEqual(placeholderTokens(html), ['{$ Footer.Label $}', '[object Object]', 'Site.Name', 'Kentico.Xperience.Admin']);
  assert.deepEqual(placeholderTokens(html, 'run kentico.xperience.admin from the cli'), ['{$ Footer.Label $}', '[object Object]', 'Site.Name']);
  assert.deepEqual(placeholderTokens('<p>Nothing to see.</p>'), []);
});

test('knownCopyOf counts the design pages, so a dotted name the source site uses passes', async () => {
  const dir = await workspace();
  const design = path.join(dir, 'build_resources', 'html_design', 'design');
  await mkdir(design, { recursive: true });
  await writeFile(path.join(design, 'platform.html'), '<script>Site.Name</script><p>Search runs on Lucene.NET.</p>');
  const known = await knownCopyOf(dir);
  assert.deepEqual(placeholderTokens('<p>Search runs on Lucene.NET and Site.Name here.</p>', known), ['Site.Name']);
});

test('resultCount reads the container marker, then falls back to counting results', () => {
  assert.equal(resultCount('<div data-search-results="7"></div>'), 7);
  assert.equal(resultCount('<article data-search-result></article><article data-search-result></article>'), 2);
  assert.equal(resultCount('<p>nothing</p>'), 0);
});

test('missing channel origins are a gate execution failure, exit code 2', async () => {
  const specValue = await spec();
  delete specValue.channels[0].origin;
  const { result, exitCode } = await run(specValue, ['--only', 'routes']);
  assert.equal(exitCode, 2);
  assert.match(result.findings[0].evidence, /channels\[\]\.origin is missing/);
});

test('links back to the source site are reported when the build has the page, or when they go to a staging host', () => {
  // deltasite: the Sponsor Hub copied stg.deltasite.example links, and Europe linked europe.deltasite.example/register-your-interest.
  const built = new Map([['/register-your-interest', 'DeltasiteEuropeWeb /register-your-interest'], ['/sponsor/sponsor-hub', 'DeltasiteWeb /sponsor/Sponsor-Hub']]);
  const html = [
    '<a href="https://stg.deltasite.example/hotel">Hotel</a>',
    '<a href="https://europe.deltasite.example/register-your-interest">Register</a>',
    '<a href="https://deltasite.example/Sponsor/Sponsor-Hub/">Hub</a>',
    '<a href="https://deltasite.example/page/terms-of-use">Terms</a>',
    '<a href="https://www.linkedin.com/company/deltasite">LinkedIn</a>',
    '<a href="/register-your-interest">Local</a>',
  ].join('');
  const problems = sourceLinkProblems(html, 'deltasite.example', built);
  assert.equal(problems.length, 3, problems.join('\n'));
  assert.match(problems[0], /non-public host stg\.deltasite\.example/);
  assert.match(problems[1], /build serves that page on DeltasiteEuropeWeb/);
  assert.match(problems[2], /Sponsor-Hub/);
  assert.deepEqual(sourceLinkProblems(html, '', built), []);
});
