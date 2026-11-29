import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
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

test('staged: a folder without STAGED.json is refused with the layout to use', async (t) => {
  const root = await tempDir(t);
  const brief = path.join(root, 'brief');
  await initBrief(brief, { brand: 'Northwind', prefix: 'Northwind' });
  await writeText(path.join(root, 'staging', 'notes.md'), '# notes');
  await assert.rejects(prepareBrief(brief, { source: `staged:${path.join(root, 'staging')}` }), /has no STAGED\.json/);
});
