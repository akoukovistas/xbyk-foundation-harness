import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';

import { initBrief } from '../../src/brief/init.ts';
import { BriefError, hashFile, isFile, loadBrief } from '../../src/brief/load.ts';
import { parseSource, prepareBrief } from '../../src/brief/prepare-poc-run.ts';
import { runReadiness } from '../../src/brief/readiness/ready.ts';
import { makeAmcRun, makeDemoRun, readJsonFile, tempDir } from './helpers.ts';

test('a source is <kind>:<path>, and only poc-run is implemented', async (t) => {
  assert.deepEqual(parseSource('poc-run:C:\\runs\\x'), { kind: 'poc-run', location: 'C:\\runs\\x' });
  assert.throws(() => parseSource('C:\\runs\\x'), BriefError);
  const root = await tempDir(t);
  await assert.rejects(prepareBrief(path.join(root, 'b'), { source: 'sales-cli:/somewhere' }), /not implemented yet \(M6 part 2/);
  await assert.rejects(prepareBrief(path.join(root, 'b'), { source: `poc-run:${root}` }), /no stages\/ folder/);
  await assert.rejects(prepareBrief(path.join(root, 'b'), { source: `poc-run:${await makeDemoRun(root)}`, mode: 'other' as never }), /--mode must be/);
});

test('passthrough records the precompiled stages, the scope decisions and the source', async (t) => {
  const root = await tempDir(t);
  const run = await makeDemoRun(root, { disabledStage: true });
  const brief = path.join(root, 'brief');
  const result = await prepareBrief(brief, { source: `poc-run:${run}` });
  assert.deepEqual(result.stages, [{ stageId: '02-brochure_site', enabled: true }, { stageId: '03-localization', enabled: false }]);

  const loaded = await loadBrief(brief);
  assert.deepEqual(loaded.problems, []);
  assert.deepEqual(loaded.manifest.project, { brand: 'Northwind Bikes', prefix: 'Northwind', slug: 'northwind-bikes', sourceUrl: 'https://northwind-bikes.example', primaryLanguage: 'en-US' });
  assert.deepEqual(loaded.manifest.precompiled!.stages.map((s) => [s.stageId, s.enabled]), [['02-brochure_site', true], ['03-localization', false]]);
  assert.equal(loaded.manifest.precompiled!.stages[0].sha256, await hashFile(path.join(run, 'stages', '02-brochure_site', 'stage-spec.json')));
  assert.equal(loaded.manifest.sections.compiled.status, 'precompiled');
  assert.deepEqual(loaded.manifest.sources, [{ id: 'poc-run', kind: 'poc-run', mode: 'passthrough' }]);

  const scope = loaded.scope!;
  assert.equal(scope.languages.decision, 'none-detected');
  assert.equal(scope.secondChannel.decision, 'none');
  assert.equal(scope.secondChannel.decidedBy, 'nothing-detected');
  assert.equal(scope.contentRights.decision, 'unconfirmed');
  assert.deepEqual(scope.confirmations, []);
  assert.deepEqual(scope.stages, [{ stageId: '02-brochure_site', enabled: true }, { stageId: '03-localization', enabled: false, disabledReason: 'no extra language was confirmed' }]);
  assert.deepEqual(scope.channels!.map((c) => c.codeName), ['NorthwindWeb']);

  const sources = loaded.sources!.sources;
  assert.equal(sources.length, 1);
  assert.equal(sources[0].ref, path.resolve(run));
  assert.equal(sources[0].copied, false);
  assert.ok(sources[0].files!['stages/02-brochure_site/stage-spec.json']);
  assert.ok(sources[0].files!['inputs/SCOPE-DECISIONS.json']);
  // No owner notes in the run: the instructions template stands.
  assert.match(await readFile(path.join(brief, 'scope', 'instructions.md'), 'utf8'), /^# Custom instructions/);
});

test('a run without recorded decisions leaves the scope for the owner', async (t) => {
  const root = await tempDir(t);
  const brief = path.join(root, 'brief');
  const result = await prepareBrief(brief, { source: `poc-run:${await makeDemoRun(root, { scope: null })}` });
  assert.match(result.warnings.join('\n'), /no inputs\/SCOPE-DECISIONS.json/);
  const { scope } = await loadBrief(brief);
  assert.equal(scope!.languages.decision, 'unconfirmed');
  assert.equal(scope!.secondChannel.decision, 'unconfirmed');
});

test('detected languages and channel candidates carry over with the POC values', async (t) => {
  const root = await tempDir(t);
  const decisions = {
    schemaVersion: 1,
    secondChannel: { candidates: ['https://shop.example.org'], decidedBy: 'nobody', decision: 'unconfirmed' },
    languages: { requested: [], decision: 'unconfirmed', detected: ['cs-CZ'], unrequested: ['cs-CZ'] },
  };
  const brief = path.join(root, 'brief');
  await prepareBrief(brief, { source: `poc-run:${await makeDemoRun(root, { scope: decisions })}` });
  const { scope } = await loadBrief(brief);
  assert.deepEqual(scope!.languages, { decision: 'unconfirmed', requested: [], detected: ['cs-CZ'], unrequested: ['cs-CZ'] });
  assert.deepEqual(scope!.secondChannel, { decision: 'unconfirmed', candidates: ['https://shop.example.org'], decidedBy: 'nobody' });
});

test('prepare fills a brief kfb init made, and records a disagreement as a conflict', async (t) => {
  const root = await tempDir(t);
  const brief = path.join(root, 'brief');
  await initBrief(brief, { brand: 'Northwind Cycles', prefix: 'Northwind' });
  const result = await prepareBrief(brief, { source: `poc-run:${await makeDemoRun(root)}` });
  assert.match(result.warnings.join('\n'), /project brand/);
  const conflicts = await readJsonFile(path.join(brief, 'readiness', 'CONFLICTS.json'));
  assert.equal(conflicts.conflicts.length, 1);
  assert.equal(conflicts.conflicts[0].resolved, false);
  const { manifest } = await loadBrief(brief);
  assert.equal(manifest.project.brand, 'Northwind Cycles'); // the brief's own value is never overwritten
  assert.equal(manifest.project.sourceUrl, 'https://northwind-bikes.example');
  // A second prepare into the same brief is refused.
  await assert.rejects(prepareBrief(brief, { source: `poc-run:${path.join(root, 'run')}` }), /already has sources/);
});

test('decompose maps amc-02: tokens, chrome-free design, asset manifest with rights and provenance', async (t) => {
  const root = await tempDir(t);
  const brief = path.join(root, 'brief');
  const result = await prepareBrief(brief, { source: `poc-run:${await makeAmcRun(root)}`, mode: 'decompose' });
  assert.equal(result.counts.routes, 17);
  assert.equal(result.counts.contentPages, 0); // amc-02 ships no content_source
  const loaded = await loadBrief(brief);
  assert.deepEqual(loaded.problems, []);
  assert.equal(loaded.tokens!.layout!.container!.px, 1440);
  assert.equal(loaded.assetManifest!.assets.length > 0, true);
  for (const asset of loaded.assetManifest!.assets) {
    assert.ok(isFile(path.join(brief, 'design', 'assets', ...asset.file.split('/'))), asset.file);
    assert.match(asset._prov.ref!, /ASSET-MANIFEST\.json#\/assets\/\d+$/);
  }
  assert.ok(isFile(path.join(brief, 'design', 'reference', 'css', 'amc.css')));
  assert.ok(isFile(path.join(brief, 'design', 'source-extras', 'DESIGN-PAGE-MAP.json')));
  const statuses = Object.fromEntries(loaded.archetypes!.archetypes.map((a) => [a.id, a.status]));
  assert.equal(statuses.home, 'captured');
  const { report } = await runReadiness(brief);
  // No copy was captured: every page route is a content-coverage blocker, and no model.json either.
  assert.ok(report.findings.some((f) => f.check === 'R-06' && f.severity === 'blocker'));
  assert.ok(report.findings.some((f) => f.check === 'R-04' && f.severity === 'blocker'));
  // amc-02 IS the exemplar, so its own strings are not contamination.
  assert.equal(report.findings.filter((f) => f.check === 'R-03' && /exemplar/.test(f.message)).length, 0);
});
