import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';

import { compileBrief, CompileRefused, formatStagePlan, NotImplemented, resolveBriefStages } from '../../src/brief/compile.ts';
import { confirmScope } from '../../src/brief/confirm.ts';
import { computeBriefHash, isFile, loadBrief } from '../../src/brief/load.ts';
import { prepareBrief } from '../../src/brief/prepare-poc-run.ts';
import { runReadiness } from '../../src/brief/readiness/ready.ts';
import { makeDemoRun, readJsonFile, tempDir } from './helpers.ts';

async function passthrough(t: Parameters<typeof tempDir>[0], runOptions: Parameters<typeof makeDemoRun>[1] = {}): Promise<string> {
  const root = await tempDir(t);
  const brief = path.join(root, 'brief');
  await prepareBrief(brief, { source: `poc-run:${await makeDemoRun(root, { padAcceptance: true, disabledStage: true, ...runOptions })}` });
  return brief;
}

test('confirm records each answer with the brief hash it was given against', async (t) => {
  const brief = await passthrough(t, {
    scope: {
      schemaVersion: 1,
      secondChannel: { candidates: ['https://shop.example.org'], decision: 'unconfirmed' },
      languages: { decision: 'unconfirmed', requested: [], detected: ['cs-CZ', 'de-DE'] },
    },
  });
  const hash = await computeBriefHash(brief);
  const added = await confirmScope(brief, { languages: ['cs-CZ'], secondChannel: 'https://shop.example.org', contentRights: 'confirmed', note: 'Jana, call 2026-10-20' });
  assert.deepEqual(added.map((c) => [c.topic, c.value, c.briefHashAtConfirm, c.by, c.note]), [
    ['languages', 'cs-CZ', hash, 'kfb confirm', 'Jana, call 2026-10-20'],
    ['secondChannel', 'https://shop.example.org', hash, 'kfb confirm', 'Jana, call 2026-10-20'],
    ['contentRights', 'confirmed', hash, 'kfb confirm', 'Jana, call 2026-10-20'],
  ]);
  const { scope, problems } = await loadBrief(brief);
  assert.deepEqual(problems, []);
  assert.deepEqual(scope!.languages, { decision: 'confirmed', requested: ['cs-CZ'], detected: ['cs-CZ', 'de-DE'], unrequested: ['de-DE'], decidedBy: 'kfb-confirm' });
  assert.deepEqual(scope!.secondChannel, { decision: 'detected', url: 'https://shop.example.org', candidates: ['https://shop.example.org'], decidedBy: 'kfb-confirm' });
  assert.equal(scope!.contentRights.decision, 'confirmed');
  assert.notEqual(await computeBriefHash(brief), hash);

  await confirmScope(brief, { languages: ['none'], secondChannel: 'regional' });
  const after = (await loadBrief(brief)).scope!;
  assert.equal(after.languages.decision, 'declined');
  assert.deepEqual(after.languages.unrequested, ['cs-CZ', 'de-DE']);
  assert.equal(after.secondChannel.decision, 'regional');
  assert.equal(after.confirmations.length, 5);
});

test('confirm refuses anything that is not an owner\'s answer', async (t) => {
  const brief = await passthrough(t);
  await assert.rejects(confirmScope(brief, {}), /nothing to confirm/);
  await assert.rejects(confirmScope(brief, { languages: ['czech'] }), /not a culture/);
  await assert.rejects(confirmScope(brief, { languages: ['en-US'] }), /primary language/);
  await assert.rejects(confirmScope(brief, { secondChannel: 'maybe' }), /none, regional or a URL/);
  await assert.rejects(confirmScope(brief, { contentRights: 'yes' }), /takes 'confirmed'/);
  await assert.rejects(confirmScope(brief, { placeholders: 'ok' }), /takes 'accept'/);
  assert.deepEqual((await loadBrief(brief)).scope!.confirmations, []);
});

test('compile refuses a brief without a current ready verdict', async (t) => {
  const brief = await passthrough(t);
  await assert.rejects(compileBrief(brief), (e) => e instanceof CompileRefused && /no readiness verdict/.test(e.message));
  await runReadiness(brief);
  await assert.rejects(compileBrief(brief), (e) => e instanceof CompileRefused && /not-ready/.test(e.message));
  await confirmScope(brief, { contentRights: 'confirmed', placeholders: 'accept' });
  await assert.rejects(compileBrief(brief), (e) => e instanceof CompileRefused && /stale/.test(e.message));
  await assert.rejects(resolveBriefStages(brief), /stale/);
});

test('compile of a precompiled brief re-validates and prints the plan; --preview writes nothing', async (t) => {
  const brief = await passthrough(t);
  await confirmScope(brief, { contentRights: 'confirmed', placeholders: 'accept' });
  await runReadiness(brief);
  const preview = await compileBrief(brief, { preview: true });
  assert.equal(preview.written, false);
  assert.equal(isFile(path.join(brief, 'compiled', 'COMPILED.json')), false);
  const plan = formatStagePlan(preview);
  assert.match(plan, /02-brochure_site\s+build\s+3 route\(s\), 2 design file\(s\), 10 acceptance check\(s\)/);
  assert.match(plan, /03-localization\s+skip\s+no extra language was confirmed/);

  const result = await compileBrief(brief);
  assert.equal(result.written, true);
  const record = await readJsonFile(path.join(brief, 'compiled', 'COMPILED.json'));
  assert.equal(record.briefHash, result.briefHash);
  // Recording the compile leaves the verdict current, so build can follow.
  assert.equal(await resolveBriefStages(brief), path.join(path.resolve(brief), 'compiled', 'stages'));
});

test('compile re-checks the compiled specs against their schema', async (t) => {
  const brief = await passthrough(t);
  await confirmScope(brief, { contentRights: 'confirmed', placeholders: 'accept' });
  // Readiness would catch this too; compile must not rely on that, so the verdict is forged for the edited brief.
  const spec = path.join(brief, 'compiled', 'stages', '02-brochure_site', 'stage-spec.json');
  const data = await readJsonFile(spec);
  data.stageNumber = '99';
  await writeFile(spec, JSON.stringify(data), 'utf8');
  const { report } = await runReadiness(brief);
  assert.equal(report.verdict, 'not-ready');
  const forged = { ...report, verdict: 'ready', findings: [] };
  await writeFile(path.join(brief, 'readiness', 'READINESS.json'), JSON.stringify(forged), 'utf8');
  await assert.rejects(compileBrief(brief), (e) => e instanceof CompileRefused && /stageNumber/.test(e.message));
});

test('compile of a decomposed brief says it is not implemented rather than faking it', async (t) => {
  const root = await tempDir(t);
  const brief = path.join(root, 'brief');
  await prepareBrief(brief, { source: `poc-run:${await makeDemoRun(root)}`, mode: 'decompose' });
  await assert.rejects(compileBrief(brief), (e) => e instanceof NotImplemented && /M6 part 2: P3\/P4\/P5 compile/.test(e.message));
  await runReadiness(brief);
  await assert.rejects(resolveBriefStages(brief), /not-ready|not compiled/);
});
