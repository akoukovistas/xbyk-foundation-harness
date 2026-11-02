// The run-folder shim: a brief written out in the layout the POC's ingest scripts read (runs/<runId>/).
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';

import { formatFrontMatter } from '../../src/brief/frontmatter.ts';
import { INSTRUCTIONS_TEMPLATE } from '../../src/brief/init.ts';
import { isFile, listFilesRecursive, loadBrief } from '../../src/brief/load.ts';
import { compileBrief } from '../../src/brief/compile.ts';
import { runReadiness } from '../../src/brief/readiness/ready.ts';
import { designFileOf, withoutProv, writeShim } from '../../src/compile/shim.ts';
import type { RoutesFile, Scope } from '../../src/brief/types.ts';
import { readJsonFile, tempDir, writeJsonFile } from '../brief/helpers.ts';
import { DEMO_SAMPLES, makeDemoBrief } from './helpers.ts';

test('design references and provenance map back to the POC layout', () => {
  assert.equal(designFileOf('home.html'), 'design/home.html');
  assert.equal(designFileOf('../source-extras/second-channel/design/a.html'), 'second-channel/design/a.html');
  assert.deepEqual(withoutProv({ a: [{ hex: '#fff', _prov: {} }], _prov: {}, b: { c: 1, _prov: 2 } }), { a: [{ hex: '#fff' }], b: { c: 1 } });
});

test('the shim holds every file the POC ingest phases read, in their shapes', async (t) => {
  const brief = await makeDemoBrief(t);
  const run = path.join(await tempDir(t), 'shim');
  const shim = await writeShim(await loadBrief(brief), run);
  assert.equal(shim.primaryChannel, 'NorthwindWeb');
  assert.equal(shim.conventionsSupplied, true);
  assert.deepEqual(shim.warnings, []);

  const files = await listFilesRecursive(run);
  for (const expected of [
    'site-profile.json', 'discovery/SITE-MAP.json', 'discovery/COPY-INDEX.json', 'design/DESIGN-TOKENS.json',
    'out/html_design/DESIGN-PAGE-MAP.json', 'out/html_design/ASSET-MANIFEST.json', 'out/html_design/design/home.html', 'out/html_design/design/css/site.css',
    'out/build_resources/content_source/home.md', 'out/build_resources/content_source/about.md', 'out/build_resources/content_source/contact.md',
    'content-model/artifacts/CONTENT-MODEL.json', 'inputs/SCOPE-DECISIONS.json', 'out/agent-resources/design-conventions/SKILL.md',
  ]) assert.ok(files.includes(expected), expected);
  // The POC's scripts never saw `_prov`; the shim's JSON carries none.
  for (const file of files.filter((f) => f.endsWith('.json'))) assert.equal((await readFile(path.join(run, file), 'utf8')).includes('_prov'), false, file);
  // kfb init's template is no owner note.
  assert.equal(isFile(path.join(run, 'inputs', 'OWNER-NOTES.md')), false);

  // The copy body is the run's original file, byte for byte, without the brief's front matter.
  assert.equal(await readFile(path.join(run, 'out', 'build_resources', 'content_source', 'home.md'), 'utf8'),
    await readFile(path.join(brief, '..', 'run', 'stages', '02-brochure_site', 'build_resources', 'content_source', 'home.md'), 'utf8'));

  const siteMap = await readJsonFile(path.join(run, 'discovery', 'SITE-MAP.json'));
  assert.equal(siteMap.target.url, 'https://northwind-bikes.example');
  assert.deepEqual(siteMap.pages.map((p: { pageId: string; routeKeyCandidate: string; navOrder: number }) => [p.pageId, p.routeKeyCandidate, p.navOrder]), [['page-001', 'home', 1], ['page-002', 'about', 2], ['page-003', 'contact', 3]]);
  assert.equal(siteMap.navigation, null);
  const pageMap = await readJsonFile(path.join(run, 'out', 'html_design', 'DESIGN-PAGE-MAP.json'));
  assert.deepEqual(pageMap.pages.map((p: { archetypeHint: string; designFile: string }) => [p.archetypeHint, p.designFile]), [['home', 'design/home.html'], ['inner', 'design/about.html'], ['inner', 'design/contact.html']]);
  const copy = await readJsonFile(path.join(run, 'discovery', 'COPY-INDEX.json'));
  assert.deepEqual(copy.pages.map((p: { contentSource: string }) => p.contentSource), ['content_source/home.md', 'content_source/about.md', 'content_source/contact.md']);
  assert.deepEqual(await readJsonFile(path.join(run, 'inputs', 'SCOPE-DECISIONS.json')), {
    schemaVersion: 1, decidedAt: '2026-10-20T09:00:00.0000000Z',
    secondChannel: { decision: 'none', decidedBy: 'nothing-detected', candidates: [] },
    languages: { decision: 'none-detected', requested: [], detected: [], unrequested: [] },
  });
  const profile = await readJsonFile(path.join(run, 'site-profile.json'));
  assert.deepEqual([profile.brand, profile.prefix, profile.primaryLanguage, profile.sourceUrl, profile.localizationMode], ['Northwind Bikes', 'Northwind', 'en-US', 'https://northwind-bikes.example', 'none']);
  assert.deepEqual(profile.secondChannelCandidates, []);
});

test('confirmed languages, owner notes and a crawled second channel reach the shim', async (t) => {
  const brief = await makeDemoBrief(t);
  const scopeFile = path.join(brief, 'scope', 'scope.json');
  const scope = await readJsonFile<Scope>(scopeFile);
  scope.languages = { decision: 'confirmed', requested: ['cs-CZ'], detected: ['cs-CZ'], unrequested: [] };
  scope.secondChannel = { decision: 'detected', url: 'https://shop.northwind-bikes.example/', candidates: ['linked subdomain shop.northwind-bikes.example'] };
  await writeJsonFile(scopeFile, scope);
  await writeFile(path.join(brief, 'scope', 'instructions.md'), `${INSTRUCTIONS_TEMPLATE}\nThe owner wants the contact form kept.\n`, 'utf8');

  // A second-channel page as a POC import keeps it: mirror under source-extras/second-channel, copy named in _prov.
  await mkdir(path.join(brief, 'design', 'source-extras', 'second-channel', 'design'), { recursive: true });
  await writeFile(path.join(brief, 'design', 'source-extras', 'second-channel', 'design', 'shop.html'), '<html><body><h1>Shop</h1></body></html>\n', 'utf8');
  await mkdir(path.join(brief, 'content', 'pages', 'shop'), { recursive: true });
  await writeFile(path.join(brief, 'content', 'pages', 'shop', 'en-US.md'), formatFrontMatter({
    pageKey: 'shop', culture: 'en-US', routeKey: 'home', _prov: { source: 'poc-run', ref: 'stages/04-multi_channel/build_resources/content_source/second-channel/page-001.md', method: 'deterministic', confidence: 'high' },
  }) + '# The shop\n', 'utf8');
  const routesFile = path.join(brief, 'sitemap', 'routes.json');
  const routes = await readJsonFile<RoutesFile>(routesFile);
  routes.routes.push({
    routeKey: 'home', pageKey: 'shop', archetype: 'home', channel: 'NorthwindShop', pageType: 'Northwind.Page', template: 'Northwind.Templates.Home',
    parentRouteKey: null, navOrder: 1, inSitemap: true, container: false,
    variants: { 'en-US': { path: '/', title: 'Shop', design: '../source-extras/second-channel/design/shop.html', content: 'shop/en-US.md' } },
    _prov: { source: 'poc-run', method: 'deterministic', confidence: 'high' },
  });
  await writeJsonFile(routesFile, routes);

  const run = path.join(await tempDir(t), 'shim');
  const shim = await writeShim(await loadBrief(brief), run);
  assert.deepEqual(shim.languages, ['cs-CZ']);
  assert.deepEqual(shim.secondRoutes.map((r) => r.channel), ['NorthwindShop']);
  assert.match(await readFile(path.join(run, 'inputs', 'OWNER-NOTES.md'), 'utf8'), /contact form kept/);
  const profile = await readJsonFile(path.join(run, 'site-profile.json'));
  assert.deepEqual(profile.languages.map((l: { culture: string; mode?: string }) => [l.culture, l.mode ?? null]), [['en-US', null], ['cs-CZ', 'port']]);
  assert.deepEqual(profile.secondChannelCandidates, ['linked subdomain shop.northwind-bikes.example']);

  const nested = await readJsonFile(path.join(run, 'second-channel', 'spec', 'fragments', 'routes.json'));
  assert.deepEqual(nested.routes[0].variants['en-US'], { path: '/', title: 'Shop', designFile: 'design/shop.html', contentSource: 'page-001.md' });
  assert.equal(await readFile(path.join(run, 'second-channel', 'out', 'build_resources', 'content_source', 'page-001.md'), 'utf8'), '# The shop\n');
  assert.equal(isFile(path.join(run, 'second-channel', 'out', 'html_design', 'design', 'shop.html')), true);
  // The primary mirror and copy do not carry the second property.
  assert.equal(isFile(path.join(run, 'out', 'html_design', 'second-channel', 'design', 'shop.html')), false);
  assert.equal(isFile(path.join(run, 'out', 'build_resources', 'content_source', 'page-001.md')), false);
});

test('a brief with no source URL compiles to stage-spec v2 without one', async (t) => {
  const brief = await makeDemoBrief(t);
  const manifestFile = path.join(brief, 'brief.json');
  const manifest = await readJsonFile(manifestFile);
  delete manifest.project.sourceUrl;
  await writeJsonFile(manifestFile, manifest);
  await runReadiness(brief);
  const result = await compileBrief(brief, { dryRun: true, responsesDir: DEMO_SAMPLES });
  assert.deepEqual(result.stages.map((s) => s.schemaVersion), [2, 2, 2, 2, 2, 2, 2]);
  const spec = await readJsonFile(path.join(brief, 'compiled', 'stages', '02-brochure_site', 'stage-spec.json'));
  assert.equal(spec.sourceUrl, undefined);
  assert.equal(spec.channels[0].domainHint, undefined);
  assert.equal((await readFile(path.join(brief, 'compiled', 'stages', '02-brochure_site', 'build_resources', 'content_model', 'webpage-items.md'), 'utf8')).includes('.invalid'), false);
});
