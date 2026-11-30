import assert from 'node:assert/strict';
import { readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';

import { prepareBrief } from '../../../src/brief/adapters/index.ts';
import { initBrief } from '../../../src/brief/init.ts';
import { isFile, loadBrief } from '../../../src/brief/load.ts';
import { runReadiness } from '../../../src/brief/readiness/ready.ts';
import { MINIMAL_MODEL, readJsonFile, tempDir } from '../helpers.ts';
import { writeText } from './helpers.ts';

const writeJsonFile = (file: string, data: unknown) => writeText(file, `${JSON.stringify(data, null, 2)}
`);

/** A staged folder as an agent writes it from a Figma file: two page types, tokens, references, copy and a model. */
async function stage(dir: string, overrides: { archetypeStatus?: string; dropReference?: boolean; badRoute?: boolean } = {}): Promise<void> {
  await writeJsonFile(path.join(dir, 'STAGED.json'), { schemaVersion: 1, source: 'figma', ref: 'https://www.figma.com/design/abc/Northwind' });
  await writeJsonFile(path.join(dir, 'sitemap', 'routes.json'), {
    schemaVersion: 1,
    routes: [
      { routeKey: 'home', pageKey: 'home', archetype: 'home', parentRouteKey: null, navOrder: null, inSitemap: true, container: false, variants: { 'en-US': { path: '/', title: 'Home', content: 'home/en-US.md', design: 'home.html' } }, _prov: { source: 'whatever', method: 'human', confidence: 'high', ref: 'figma:1:2' } },
      { routeKey: overrides.badRoute ? 'About Us' : 'about', pageKey: 'about', archetype: 'content', parentRouteKey: 'home', navOrder: 1, inSitemap: true, container: false, variants: { 'en-US': { path: '/about', title: 'About', content: 'about/en-US.md' } } },
    ],
  });
  await writeJsonFile(path.join(dir, 'sitemap', 'navigation.json'), { schemaVersion: 1, menus: [{ id: 'main', items: [{ label: 'About', routeKey: 'about' }] }] });
  await writeJsonFile(path.join(dir, 'design', 'tokens.json'), {
    kind: 'design-tokens',
    palette: ['#111111', '#ffffff', '#0055ff', '#ff5500', '#eeeeee', '#333333', '#00aa55', '#aa0055'].map((hex, i) => ({ hex, name: `color/${i}` })),
    fontFamilies: [{ family: 'Inter', stack: 'Inter, sans-serif', role: 'body' }],
    layout: { container: { px: 1200 } },
  });
  await writeJsonFile(path.join(dir, 'design', 'archetypes.json'), {
    schemaVersion: 1,
    archetypes: [
      { id: 'home', status: overrides.archetypeStatus ?? 'generated', reference: 'home.html', routeKeys: ['home'], _prov: { confidence: 'high' } },
      { id: 'content', status: 'generated', reference: 'content.html', routeKeys: ['about'] },
    ],
  });
  if (!overrides.dropReference) await writeText(path.join(dir, 'design', 'reference', 'home.html'), '<!doctype html><title>Home</title><h1>Home</h1>');
  await writeText(path.join(dir, 'design', 'reference', 'content.html'), '<!doctype html><title>About</title><h1>About</h1>');
  await writeText(path.join(dir, 'design', 'assets', 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  await writeText(path.join(dir, 'content', 'pages', 'home', 'en-US.md'), '---\npageKey: home\nculture: en-US\nrouteKey: home\ntitle: Home\nref: "figma:1:2"\n---\n# Welcome to Northwind\n');
  await writeText(path.join(dir, 'content', 'pages', 'about', 'en-US.md'), '---\npageKey: about\nculture: en-US\nrouteKey: about\ntitle: About\n---\n# About Northwind\n\nWe sell bicycles.\n');
  await writeJsonFile(path.join(dir, 'content-model', 'model.json'), MINIMAL_MODEL);
  await writeText(path.join(dir, 'content-model', 'docs', 'model.md'), '# Model\n\nOne page type.\n');
  await writeText(path.join(dir, 'PROVENANCE.md'), '# Provenance\n\nhome: frame 1:2\n');
  await writeText(path.join(dir, 'appsettings.json'), '{"ConnectionStrings":{"x":"secret"}}');
}

test('staged: an agent-written folder imports routes, menus, tokens, references, assets, pages and model as agentic', async (t) => {
  const root = await tempDir(t);
  const brief = path.join(root, 'brief');
  const staged = path.join(root, 'staging');
  await initBrief(brief, { brand: 'Northwind', prefix: 'Northwind' });
  await stage(staged);
  const result = await prepareBrief(brief, { source: `staged:${staged}` });
  assert.equal(result.sourceId, 'staged');
  const { pagesWritten, filesCopied, ...counts } = result.counts;
  assert.deepEqual(counts, { routes: 2, menus: 1, pages: 2, archetypes: 2, references: 2, assets: 1, tokens: 1, model: 1, skipped: 1 });
  assert.equal(pagesWritten, 2);
  assert.deepEqual(result.followUps, []);

  const routes = await readJsonFile(path.join(brief, 'sitemap', 'routes.json')) as any;
  // The agent cannot claim another source or a human edit: source and method are the tool's.
  assert.deepEqual(routes.routes.find((r: any) => r.routeKey === 'home')._prov, { source: 'staged', ref: 'figma:1:2', method: 'agentic', confidence: 'high' });
  assert.equal(routes.routes.find((r: any) => r.routeKey === 'about')._prov.confidence, 'medium');
  // A representative route staged without a design link gets its archetype's reference, so compile finds it.
  assert.equal(routes.routes.find((r: any) => r.routeKey === 'about').variants['en-US'].design, 'content.html');
  assert.match(result.warnings.join('\n'), /route "about" \(en-US\): design set to content\.html/);
  // A generated reference is never more than medium confidence.
  const archetypes = await readJsonFile(path.join(brief, 'design', 'archetypes.json')) as any;
  assert.equal(archetypes.archetypes.find((a: any) => a.id === 'home')._prov.confidence, 'medium');
  assert.ok(isFile(path.join(brief, 'design', 'reference', 'home.html')));
  assert.ok(isFile(path.join(brief, 'design', 'assets', 'logo.svg')));
  assert.ok(isFile(path.join(brief, 'content-model', 'docs', 'model.md')));
  assert.ok(isFile(path.join(brief, 'sources', 'staged', 'PROVENANCE.md')));
  assert.ok(!isFile(path.join(brief, 'sources', 'staged', 'appsettings.json')), 'secrets are never copied');
  assert.match(await readFile(path.join(brief, 'content', 'pages', 'about', 'en-US.md'), 'utf8'), /We sell bicycles\./);

  const { problems } = await loadBrief(brief);
  assert.deepEqual(problems, []);
  const { report } = await runReadiness(brief);
  const blockers = report.findings.filter((f) => f.severity === 'blocker').map((f) => `${f.check} ${f.message}`);
  assert.deepEqual(blockers, []);
  assert.ok(report.findings.some((f) => f.check === 'R-05' && /generated reference/.test(f.message)));
});

test('staged: "captured" is recorded as captured-unverified', async (t) => {
  const root = await tempDir(t);
  const brief = path.join(root, 'brief');
  const staged = path.join(root, 'staging');
  await initBrief(brief, { brand: 'Northwind', prefix: 'Northwind' });
  await stage(staged, { archetypeStatus: 'captured' });
  const result = await prepareBrief(brief, { source: `staged:${staged}` });
  assert.match(result.warnings.join('\n'), /captured-unverified/);
  const archetypes = await readJsonFile(path.join(brief, 'design', 'archetypes.json')) as any;
  assert.equal(archetypes.archetypes.find((a: any) => a.id === 'home').status, 'captured-unverified');
});

test('staged: schema problems and missing references refuse the whole folder and name every problem', async (t) => {
  const root = await tempDir(t);
  const brief = path.join(root, 'brief');
  const staged = path.join(root, 'staging');
  await initBrief(brief, { brand: 'Northwind', prefix: 'Northwind' });
  await stage(staged, { dropReference: true, badRoute: true });
  await assert.rejects(prepareBrief(brief, { source: `staged:${staged}` }), (error: Error) => {
    assert.match(error.message, /nothing was imported/);
    assert.match(error.message, /home\.html, which the staged folder does not have/);
    assert.match(error.message, /sitemap\/routes\.json/);
    return true;
  });
  assert.deepEqual((await readJsonFile(path.join(brief, 'sitemap', 'routes.json'))).routes, []);
});

test('staged: a stylesheet that holds a serialised Buffer or JSON is refused', async (t) => {
  const root = await tempDir(t);
  const brief = path.join(root, 'brief');
  const staged = path.join(root, 'staging');
  await initBrief(brief, { brand: 'Northwind', prefix: 'Northwind' });
  await stage(staged);
  await writeJsonFile(path.join(staged, 'design', 'reference', 'css', 'main.css'), { type: 'Buffer', data: [98, 111, 100, 121] });
  await writeJsonFile(path.join(staged, 'design', 'reference', 'css', 'other.css'), { body: 1 });
  await writeText(path.join(staged, 'design', 'reference', 'css', 'fine.css'), 'body { color: #111; }\n');
  await assert.rejects(prepareBrief(brief, { source: `staged:${staged}` }), (error: Error) => {
    assert.match(error.message, /css\/main\.css: holds a serialised Node Buffer/);
    assert.match(error.message, /css\/other\.css: is a JSON document, not a stylesheet/);
    assert.doesNotMatch(error.message, /fine\.css/);
    return true;
  });
});

test('staged: a design link shared with routes the archetype does not name is dropped', async (t) => {
  const root = await tempDir(t);
  const brief = path.join(root, 'brief');
  const staged = path.join(root, 'staging');
  await initBrief(brief, { brand: 'Northwind', prefix: 'Northwind' });
  await stage(staged);
  const routesFile = path.join(staged, 'sitemap', 'routes.json');
  const data = JSON.parse(await readFile(routesFile, 'utf8'));
  data.routes[1].variants['en-US'].design = 'home.html';
  await writeJsonFile(routesFile, data);
  const result = await prepareBrief(brief, { source: `staged:${staged}` });
  assert.match(result.warnings.join('\n'), /design link to home\.html kept on "home", whose copy it shows, and dropped from about/);
  const routes = await readJsonFile(path.join(brief, 'sitemap', 'routes.json')) as any;
  assert.equal(routes.routes.find((r: any) => r.routeKey === 'home').variants['en-US'].design, 'home.html');
  // Dropped from home's reference, then given its own archetype's.
  assert.equal(routes.routes.find((r: any) => r.routeKey === 'about').variants['en-US'].design, 'content.html');
});

test('staged: an archetype naming all its routes links its reference to the one route it shows', async (t) => {
  const root = await tempDir(t);
  const brief = path.join(root, 'brief');
  const staged = path.join(root, 'staging');
  await initBrief(brief, { brand: 'Northwind', prefix: 'Northwind' });
  await stage(staged);
  // Three posts, every one linked to the article reference, which is the second post's page (its <title> says so).
  const routesFile = path.join(staged, 'sitemap', 'routes.json');
  const data = JSON.parse(await readFile(routesFile, 'utf8'));
  for (const [key, title] of [['first-post', 'First post'], ['second-post', "Don't panic"], ['third-post', 'Third post']]) {
    data.routes.push({
      routeKey: key, pageKey: key, archetype: 'article', parentRouteKey: 'home', navOrder: null, inSitemap: true, container: false,
      variants: { 'en-US': { path: `/${key}`, title, content: `${key}/en-US.md`, design: 'article.html' } },
    });
    await writeText(path.join(staged, 'content', 'pages', key, 'en-US.md'), `---\npageKey: ${key}\nculture: en-US\nrouteKey: ${key}\ntitle: ${key}\n---\n# ${title}\n`);
  }
  await writeJsonFile(routesFile, data);
  const archetypesFile = path.join(staged, 'design', 'archetypes.json');
  const archetypes = JSON.parse(await readFile(archetypesFile, 'utf8'));
  archetypes.archetypes.push({ id: 'article', status: 'captured-unverified', reference: 'article.html', routeKeys: ['first-post', 'second-post', 'third-post'] });
  await writeJsonFile(archetypesFile, archetypes);
  await writeText(path.join(staged, 'design', 'reference', 'article.html'), '<!doctype html><title>Don&rsquo;t panic | Northwind</title><h1>Don’t panic</h1>');
  const result = await prepareBrief(brief, { source: `staged:${staged}` });
  const routes = await readJsonFile(path.join(brief, 'sitemap', 'routes.json')) as any;
  const design = (key: string) => routes.routes.find((r: any) => r.routeKey === key).variants['en-US'].design;
  assert.equal(design('second-post'), 'article.html');
  assert.equal(design('first-post'), undefined);
  assert.equal(design('third-post'), undefined);
  assert.match(result.warnings.join('\n'), /kept on "second-post", whose copy it shows, and dropped from first-post, third-post/);
});

test('staged: a folder without STAGED.json is refused with the layout to use', async (t) => {
  const root = await tempDir(t);
  const brief = path.join(root, 'brief');
  await initBrief(brief, { brand: 'Northwind', prefix: 'Northwind' });
  await writeText(path.join(root, 'staging', 'notes.md'), '# notes');
  await assert.rejects(prepareBrief(brief, { source: `staged:${path.join(root, 'staging')}` }), /has no STAGED\.json/);
});

test('staged: importing the same folder again replaces the earlier import instead of disagreeing with it', async (t) => {
  const root = await tempDir(t);
  const brief = path.join(root, 'brief');
  const staged = path.join(root, 'staging');
  await initBrief(brief, { brand: 'Northwind', prefix: 'Northwind' });
  await stage(staged);
  await prepareBrief(brief, { source: `staged:${staged}` });

  // The agent fixes its staging: "about" becomes "company" with a new title, the content page type gets a new reference.
  const routesFile = path.join(staged, 'sitemap', 'routes.json');
  const routes = JSON.parse(await readFile(routesFile, 'utf8'));
  routes.routes[1] = { ...routes.routes[1], routeKey: 'company', pageKey: 'company', variants: { 'en-US': { path: '/company', title: 'Company', content: 'company/en-US.md' } } };
  await writeJsonFile(routesFile, routes);
  await rm(path.join(staged, 'content', 'pages', 'about'), { recursive: true });
  await writeText(path.join(staged, 'content', 'pages', 'company', 'en-US.md'), '---\npageKey: company\nculture: en-US\nrouteKey: company\ntitle: Company\n---\n# Company\n');
  await writeText(path.join(staged, 'design', 'reference', 'content.html'), '<!doctype html><title>Company</title><h1>Company</h1>');
  const archetypesFile = path.join(staged, 'design', 'archetypes.json');
  const archetypes = JSON.parse(await readFile(archetypesFile, 'utf8'));
  archetypes.archetypes[1].routeKeys = ['company'];
  await writeJsonFile(archetypesFile, archetypes);
  await writeJsonFile(path.join(staged, 'sitemap', 'navigation.json'), { schemaVersion: 1, menus: [{ id: 'main', items: [{ label: 'Company', routeKey: 'company' }] }] });

  const again = await prepareBrief(brief, { source: `staged:${staged}` });
  assert.equal(again.sourceId, 'staged', 'the same folder keeps its source id');
  assert.deepEqual(again.conflicts, { added: 0, unresolved: 0 });
  const loaded = await loadBrief(brief);
  assert.deepEqual(loaded.routes!.routes.map((r) => r.routeKey).sort(), ['company', 'home']);
  assert.ok(!isFile(path.join(brief, 'content', 'pages', 'about', 'en-US.md')), 'the earlier page is gone');
  assert.match(await readFile(path.join(brief, 'design', 'reference', 'content.html'), 'utf8'), /Company/);
  assert.equal(loaded.archetypes!.archetypes.length, 2);
  assert.deepEqual(loaded.manifest.sources, [{ id: 'staged', kind: 'staged' }]);
  const sources = await readJsonFile(path.join(brief, 'sources', 'SOURCES.json'));
  assert.equal(sources.sources.length, 1);
  const { report } = await runReadiness(brief);
  assert.deepEqual(report.findings.filter((f) => f.severity === 'blocker').map((f) => f.message), []);
});
