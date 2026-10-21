import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';

import { prepareBrief } from '../../../src/brief/adapters/index.ts';
import { initBrief } from '../../../src/brief/init.ts';
import { isFile, loadBrief } from '../../../src/brief/load.ts';
import { runReadiness } from '../../../src/brief/readiness/ready.ts';
import { MINIMAL_MODEL, readJsonFile, tempDir, writeJsonFile } from '../helpers.ts';
import { writeText } from './helpers.ts';

// ------------------------------------------------------------------------------------------------ content-model ---

test('content-model: a schema-valid model is copied as supplied, at high confidence', async (t) => {
  const root = await tempDir(t);
  const brief = path.join(root, 'brief');
  await initBrief(brief, { brand: 'Northwind', prefix: 'Northwind' });
  const file = path.join(root, 'model.json');
  await writeJsonFile(file, MINIMAL_MODEL);
  const result = await prepareBrief(brief, { source: `content-model:${file}` });
  assert.equal(result.counts.model, 1);
  assert.deepEqual(result.followUps, []);
  assert.deepEqual(await readJsonFile(path.join(brief, 'content-model', 'model.json')), MINIMAL_MODEL);
  const { manifest, problems } = await loadBrief(brief);
  assert.deepEqual(problems, []);
  assert.deepEqual(manifest.sections.contentModel, { status: 'present', _prov: { source: 'content-model', ref: 'model.json', method: 'deterministic', confidence: 'high' } });
  const { report } = await runReadiness(brief);
  assert.equal(report.findings.filter((f) => f.check === 'R-04' && f.severity === 'blocker').length, 0);
  assert.equal(report.findings.filter((f) => f.check === 'R-01').length, 0);
});

test('content-model: validator-rule findings are copied anyway and readiness R-01 names them', async (t) => {
  const root = await tempDir(t);
  const brief = path.join(root, 'brief');
  await initBrief(brief, { brand: 'Northwind', prefix: 'Northwind' });
  const model = structuredClone(MINIMAL_MODEL) as Record<string, any>;
  model.contentTypes = [{ name: 'Northwind.Page', reusableFieldSchemas: ['Northwind.Missing'], fields: [{ name: 'PageLink', dataType: 'webpages', required: false }] }];
  const file = path.join(root, 'model.json');
  await writeJsonFile(file, model);
  const result = await prepareBrief(brief, { source: `content-model:${file}` });
  assert.match(result.warnings.join('\n'), /2 validator finding\(s\)/);
  assert.ok(isFile(path.join(brief, 'content-model', 'model.json')));
  const { report } = await runReadiness(brief);
  const r01 = report.findings.filter((f) => f.check === 'R-01');
  assert.deepEqual(r01.map((f) => /rule ([a-z-]+)/.exec(f.message)![1]), ['selector-limits', 'schema-reference']);
  assert.match(r01[0].answer!, /selector-limit repair/);
});

test('content-model: an unknown JSON shape is kept as evidence; readiness asks for the model step until a model arrives', async (t) => {
  const root = await tempDir(t);
  const brief = path.join(root, 'brief');
  await initBrief(brief, { brand: 'Northwind', prefix: 'Northwind' });
  const odd = path.join(root, 'kontent-export.json');
  await writeJsonFile(odd, { types: [{ codename: 'article', elements: [] }] });
  const result = await prepareBrief(brief, { source: `content-model:${odd}` });
  assert.equal(result.followUps[0].step, 'model');
  assert.ok(isFile(path.join(brief, 'sources', 'content-model', 'kontent-export.json')));
  assert.ok(!isFile(path.join(brief, 'content-model', 'model.json')));
  let report = (await runReadiness(brief)).report;
  const r04 = report.findings.filter((f) => f.check === 'R-04' && f.severity === 'blocker');
  assert.equal(r04.length, 1);
  assert.match(r04[0].message, /not a content model in the supported shape.*sources\/content-model\/kontent-export\.json/s);

  // A valid model from a second source settles it: the follow-up turns FYI.
  const good = path.join(root, 'model.json');
  await writeJsonFile(good, MINIMAL_MODEL);
  const second = await prepareBrief(brief, { source: `content-model:${good}` });
  assert.equal(second.sourceId, 'content-model-2');
  report = (await runReadiness(brief)).report;
  assert.equal(report.findings.filter((f) => f.check === 'R-04' && f.severity === 'blocker').length, 0);
  assert.ok(report.findings.some((f) => f.check === 'R-04' && f.severity === 'info' && /no longer needed/.test(f.message)));
  await assert.rejects(prepareBrief(brief, { source: `content-model:${path.join(root, 'missing.json')}` }), /not found/);
});

// ----------------------------------------------------------------------------------------------------- markdown ---

async function markdownFolder(root: string): Promise<string> {
  const dir = path.join(root, 'pages');
  await writeText(path.join(dir, 'home.md'), '---\nroutekey: ignored\npath: /\narchetype: home\ntitle: Welcome\nnavOrder: 1\n---\n# Welcome to Northwind\n\nBikes built in Brno since 1998.\n');
  await writeText(path.join(dir, 'about.md'), '---\nrouteKey: about\narchetype: content\nnavOrder: 2\n---\n# About Northwind\n\nThree generations of frame builders.\n');
  await writeText(path.join(dir, 'about-team.md'), '---\nrouteKey: about/team\nparent: about\narchetype: content\nnavOrder: 1\ntitle: "Our team"\n---\nTwelve people, one workshop.\n');
  await writeText(path.join(dir, 'cs-CZ', 'about.md'), '---\nrouteKey: about\ntitle: O nás\n---\n# O Northwindu\n\nTři generace rámařů.\n');
  await writeText(path.join(dir, 'notes', 'meeting.md'), '# Kick-off notes\n\nThe owner wants a dealer map later.\n');
  await writeText(path.join(dir, 'bad.md'), '---\nrouteKey: Not A Key\n---\nx\n');
  await writeText(path.join(dir, 'appsettings.json'), '{"never":"read"}');
  return dir;
}

test('markdown: front matter makes routes, copy and the main menu; files without it go to the notes step', async (t) => {
  const root = await tempDir(t);
  const brief = path.join(root, 'brief');
  await initBrief(brief, { brand: 'Northwind Bikes', prefix: 'Northwind' });
  const result = await prepareBrief(brief, { source: `markdown:${await markdownFolder(root)}` });
  assert.deepEqual({ pages: result.counts.pages, routes: result.counts.routes, unmapped: result.counts.unmapped }, { pages: 4, routes: 3, unmapped: 2 });
  const loaded = await loadBrief(brief);
  assert.deepEqual(loaded.problems, []);
  const routes = loaded.routes!.routes;
  assert.deepEqual(routes.map((r) => [r.routeKey, r.archetype, r.parentRouteKey, r.navOrder, Object.keys(r.variants).sort().join()]), [
    ['about', 'content', null, 2, 'cs-CZ,en-US'],
    ['about/team', 'content', 'about', 1, 'en-US'],
    ['home', 'home', null, 1, 'en-US'],
  ]);
  assert.deepEqual(routes[0].variants['cs-CZ'], { path: '/about', title: 'O nás', content: 'about/cs-CZ.md' });
  assert.equal(routes[0].variants['en-US'].title, 'About Northwind'); // from the first heading
  assert.equal(routes[2].variants['en-US'].path, '/');
  assert.equal(routes[2]._prov.confidence, 'high'); // everything stated
  assert.equal(routes[0]._prov.confidence, 'medium'); // path and title derived
  const body = await readFile(path.join(brief, 'content', 'pages', 'about--team', 'en-US.md'), 'utf8');
  assert.match(body, /---\n\nTwelve people, one workshop\.\n$|---\nTwelve people, one workshop\.\n$/);
  assert.deepEqual(loaded.navigation!.menus[0].items, [
    { label: 'Welcome', routeKey: 'home' },
    { label: 'About Northwind', routeKey: 'about', children: [{ label: 'Our team', routeKey: 'about/team' }] },
  ]);
  assert.deepEqual(loaded.archetypes!.archetypes.map((a) => [a.id, a.status]), [['content', 'missing'], ['home', 'missing']]);
  assert.ok(isFile(path.join(brief, 'sources', 'markdown', 'unmapped', 'notes', 'meeting.md')));
  assert.deepEqual(loaded.scope!.languages, { decision: 'unconfirmed', requested: [], detected: ['cs-CZ'], unrequested: ['cs-CZ'] });

  const { report } = await runReadiness(brief);
  const byCheck = (id: string) => report.findings.filter((f) => f.check === id);
  // the notes step for the two files, no design yet, no model yet, the detected language to decide
  assert.ok(byCheck('R-06').some((f) => f.severity === 'warning' && /2 Markdown file\(s\) do not say which page/.test(f.message) && /notes\/meeting\.md \(no front matter\)/.test(f.message)));
  assert.equal(byCheck('R-05').filter((f) => /has no design reference/.test(f.message)).length, 2);
  assert.ok(byCheck('R-05').some((f) => /no design tokens/.test(f.message)));
  assert.ok(byCheck('R-04').some((f) => f.severity === 'blocker'));
  assert.ok(byCheck('R-08').some((f) => f.group === 'decide' && /cs-CZ/.test(f.message)));
  assert.equal(report.verdict, 'not-ready');
});

test('markdown: a folder with nothing mappable still records the source and asks for the notes step', async (t) => {
  const root = await tempDir(t);
  const brief = path.join(root, 'brief');
  await initBrief(brief, { brand: 'Northwind', prefix: 'Northwind' });
  await writeText(path.join(root, 'notes', 'brief.md'), 'Just notes from the call.\n');
  const result = await prepareBrief(brief, { source: `markdown:${path.join(root, 'notes')}` });
  assert.equal(result.followUps[0].step, 'notes');
  const { report } = await runReadiness(brief);
  assert.ok(report.findings.some((f) => f.check === 'R-03' && /no routes/.test(f.message)));
  assert.ok(report.findings.some((f) => f.check === 'R-06' && /notes step/.test(f.answer ?? '')));
  // a markdown source cannot create a brief on its own: nothing says the brand
  await assert.rejects(prepareBrief(path.join(root, 'new'), { source: `markdown:${path.join(root, 'notes')}` }), /run kfb init first, or pass --brand and --prefix/);
});
