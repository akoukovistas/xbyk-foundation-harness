// The brief golden: a POC run imported as a brief compiles to identical stage specs (M6 exit criterion), and the same
// run decomposed yields routes, content and design sections with provenance.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';

import { compileBrief } from '../../src/brief/compile.ts';
import { confirmScope } from '../../src/brief/confirm.ts';
import { parseFrontMatter } from '../../src/brief/frontmatter.ts';
import { listFilesRecursive, loadBrief } from '../../src/brief/load.ts';
import { prepareBrief } from '../../src/brief/prepare-poc-run.ts';
import { runReadiness } from '../../src/brief/readiness/ready.ts';
import { DEMO, MINIMAL_MODEL, makeDemoRun, readJsonFile, tempDir } from './helpers.ts';

test('golden: prepare passthrough -> ready -> compile reproduces the run\'s stage folder byte for byte', async (t) => {
  const root = await tempDir(t);
  const run = await makeDemoRun(root, { padAcceptance: true, ownerNotes: '# Owner notes\n\nNo blog.\n', agentResources: true });
  const brief = path.join(root, 'brief');

  const prepared = await prepareBrief(brief, { source: `poc-run:${run}` });
  assert.equal(prepared.mode, 'passthrough');
  assert.deepEqual(prepared.stages, [{ stageId: '02-brochure_site', enabled: true }]);

  const first = await runReadiness(brief);
  assert.equal(first.report.verdict, 'not-ready');
  assert.deepEqual(first.report.findings.filter((f) => f.group === 'decide').map((f) => f.check), ['R-08']); // content rights
  assert.ok(first.report.findings.some((f) => f.check === 'R-07' && f.severity === 'blocker')); // demo's 555 number

  await confirmScope(brief, { contentRights: 'confirmed', placeholders: 'accept', note: 'test owner' });
  const second = await runReadiness(brief);
  assert.equal(second.report.verdict, 'ready-with-warnings');
  assert.equal(second.report.counts.blockers, 0);

  const compiled = await compileBrief(brief);
  assert.equal(compiled.mode, 'precompiled');
  assert.deepEqual(compiled.stages.map((s) => [s.stageId, s.enabled, s.routes, s.acceptance]), [['02-brochure_site', true, 3, 10]]);

  const source = path.join(run, 'stages', '02-brochure_site');
  const target = path.join(brief, 'compiled', 'stages', '02-brochure_site');
  const sourceFiles = await listFilesRecursive(source);
  assert.deepEqual(await listFilesRecursive(target), sourceFiles);
  for (const file of sourceFiles) {
    assert.ok((await readFile(path.join(source, file))).equals(await readFile(path.join(target, file))), `${file} differs`);
  }
  // run.ts finds the design-conventions skill beside the stages folder it builds from.
  assert.equal(await readFile(path.join(brief, 'compiled', 'agent-resources', 'design-conventions', 'SKILL.md'), 'utf8'), '# Design conventions\n');
  assert.equal(await readFile(path.join(brief, 'scope', 'instructions.md'), 'utf8'), '# Owner notes\n\nNo blog.\n');
});

test('golden: the unmodified demo-3page run fails the POC preflight rule of ten acceptance checks', async (t) => {
  const root = await tempDir(t);
  const brief = path.join(root, 'brief');
  await prepareBrief(brief, { source: `poc-run:${await makeDemoRun(root)}` });
  const { report } = await runReadiness(brief);
  const r01 = report.findings.filter((f) => f.check === 'R-01' && f.severity === 'blocker');
  assert.equal(r01.length, 1);
  assert.match(r01[0].message, /at least 10 acceptance checks: the spec declares 6/);
});

test('golden: decompose of the same run writes routes, content and design with provenance', async (t) => {
  const root = await tempDir(t);
  const run = await makeDemoRun(root, { model: MINIMAL_MODEL, tokens: true });
  const brief = path.join(root, 'brief');
  const result = await prepareBrief(brief, { source: `poc-run:${run}`, mode: 'decompose' });
  assert.deepEqual(result.counts, { referenceFiles: 4, assetFiles: 0, routes: 3, contentPages: 3, archetypes: 2, modelDocs: 4 });

  const loaded = await loadBrief(brief);
  assert.deepEqual(loaded.problems, []);
  assert.equal(loaded.manifest.precompiled, undefined);
  assert.deepEqual(loaded.routes!.routes.map((r) => [r.routeKey, r.archetype, r.variants['en-US'].content, r.variants['en-US'].design]), [
    ['home', 'home', 'home/en-US.md', 'home.html'],
    ['about', 'inner', 'about/en-US.md', 'about.html'],
    ['contact', 'inner', 'contact/en-US.md', 'contact.html'],
  ]);
  for (const route of loaded.routes!.routes) {
    assert.deepEqual(route._prov, { source: 'poc-run', ref: route._prov.ref, method: 'deterministic', confidence: 'high' });
    assert.match(route._prov.ref!, /^stages\/02-brochure_site\/stage-spec\.json#\/routes\/\d$/);
  }

  // Copy is verbatim below the front matter.
  for (const page of ['home', 'about', 'contact']) {
    const parsed = parseFrontMatter(await readFile(path.join(brief, 'content', 'pages', page, 'en-US.md'), 'utf8'));
    assert.equal(parsed.body, await readFile(path.join(DEMO, 'build_resources', 'content_source', `${page}.md`), 'utf8'));
    assert.equal((parsed.data!._prov as { ref: string }).ref, `stages/02-brochure_site/build_resources/content_source/${page}.md`);
  }

  for (const file of ['home.html', 'about.html', 'contact.html', 'css/site.css']) {
    assert.ok((await readFile(path.join(brief, 'design', 'reference', ...file.split('/')))).equals(await readFile(path.join(DEMO, 'build_resources', 'html_design', 'design', ...file.split('/')))));
  }
  assert.deepEqual(loaded.archetypes!.archetypes.map((a) => [a.id, a.status, a.reference]), [['home', 'captured', 'home.html'], ['inner', 'captured', 'about.html']]);
  assert.equal(loaded.tokens!._prov.source, 'poc-run');
  assert.ok(loaded.tokens!.palette!.every((entry) => (entry._prov as { method: string }).method === 'deterministic'));
  assert.equal(loaded.assetManifest!._prov.ref, 'stages/02-brochure_site/build_resources/html_design/ASSET-MANIFEST.json');
  assert.deepEqual(await readJsonFile(path.join(brief, 'content-model', 'model.json')), MINIMAL_MODEL);
  assert.deepEqual(await listFilesRecursive(path.join(brief, 'content-model', 'docs')), ['content-model.md', 'content-types.md', 'presentation-and-governance.md', 'webpage-items.md']);
  assert.deepEqual(loaded.navigation!.menus[0].items.map((i) => i.routeKey), ['home', 'about', 'contact']);
  assert.equal(loaded.manifest.sections.design.status, 'present');

  // With the owner's answers the decomposed brief is ready; only compile is still M6 part 2.
  await confirmScope(brief, { contentRights: 'confirmed', placeholders: 'accept' });
  const { report } = await runReadiness(brief);
  assert.equal(report.counts.blockers, 0, JSON.stringify(report.findings, null, 1));
  assert.equal(report.mode, 'brief');
});
