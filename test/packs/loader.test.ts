import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { loadPackSet, PACKS_DIR, PackError, REPO_ROOT } from '../../src/packs/loader.ts';
import { toPocManifest } from '../../src/packs/poc-manifest.ts';
import { describeCondition, evaluateCondition } from '../../src/pipeline/pipeline.ts';
import type { Pack } from '../../src/packs/types.ts';

// The packs the POC's stage manifest describes; kentico.migration (stage 08) has no POC counterpart (D-35).
const POC_PACKS = ['kentico.core', 'kentico.brochure-site', 'kentico.localization', 'kentico.multi-channel', 'kentico.search-maps', 'kentico.admin-localization', 'kentico.forms'];

const baseline = async (name: string) =>
  JSON.parse(await readFile(path.join(REPO_ROOT, 'parity', 'baseline', name), 'utf8'));

// One deliberate departure: the POC ran stage 06 always; here it runs only when the run has an administration
// language, so a single-language site isn't given admin localization nobody asked for. The POC has no RunWhen for it.
const asPoc = (set: Awaited<ReturnType<typeof loadPackSet>>) => {
  const admin = set.stages.find((stage) => stage.id === '06');
  if (admin) assert.deepEqual(admin.when, { fact: 'run.adminLanguages', nonEmpty: true });
  return toPocManifest({ ...set, stages: set.stages.map((stage) => (stage === admin ? { ...stage, when: { always: true } } : stage)) });
};

test('the core packs say exactly what the POC stage manifest said, but for when stage 06 runs', async () => {
  assert.deepEqual(asPoc(await loadPackSet({ include: POC_PACKS })), await baseline('stages.psd1.json'));
});

test('the dryrun profile reproduces the POC dry-run manifest, but for when stage 06 runs', async () => {
  assert.deepEqual(asPoc(await loadPackSet({ profile: 'dryrun', include: POC_PACKS })), await baseline('stages.dryrun.psd1.json'));
});

test('admin localization runs only with an administration language', async () => {
  const admin = (await loadPackSet()).stages.find((stage) => stage.id === '06')!;
  assert.equal(evaluateCondition(admin.when, { languages: [] }), false);
  assert.equal(evaluateCondition(admin.when, { languages: [], adminLanguages: [] }), false);
  assert.equal(evaluateCondition(admin.when, { languages: ['de-DE'], adminLanguages: ['de-DE'] }), true);
  assert.match(describeCondition(admin.when), /^no administration language: /);
});

test('budget sums above the run cap are warnings, worded like the POC lint (stage 02 fits its ceiling since af8653b)', async () => {
  assert.deepEqual((await loadPackSet()).warnings, [
    'the stage ceilings total $3050, above the run cap of $1200',
  ]);
});

test('stages run in order and carry their pack folder and stageId', async () => {
  const set = await loadPackSet();
  assert.deepEqual(set.stages.map((s) => s.stageId), ['02-brochure_site', '03-localization', '04-multi_channel', '05-integrations', '06-admin_localization', '07-forms', '08-migration']);
  assert.equal(set.stages[0].packDir, path.join(PACKS_DIR, 'kentico.brochure-site'));
  assert.equal(set.gates.search.packId, 'kentico.search-maps');
});

async function withPacks(edit: (packs: Record<string, Pack>) => void, run: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(path.join(tmpdir(), 'kfb-packs-'));
  try {
    await cp(PACKS_DIR, dir, { recursive: true });
    const ids = ['kentico.core', 'kentico.brochure-site'];
    const packs: Record<string, Pack> = {};
    for (const id of ids) packs[id] = JSON.parse(await readFile(path.join(dir, id, 'pack.json'), 'utf8'));
    edit(packs);
    for (const id of ids) await writeFile(path.join(dir, id, 'pack.json'), JSON.stringify(packs[id]));
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function problemsFor(edit: (packs: Record<string, Pack>) => void): Promise<string[]> {
  let problems: string[] = [];
  await withPacks(edit, async (dir) => {
    try {
      await loadPackSet({ packsDir: dir, include: ['kentico.core', 'kentico.brochure-site'] });
    } catch (error) {
      if (!(error instanceof PackError)) throw error;
      problems = error.problems;
    }
  });
  return problems;
}

test('a stage naming an undeclared gate is rejected', async () => {
  const problems = await problemsFor((p) => p['kentico.brochure-site'].stages![0].gates.order.push('lighthouse'));
  assert.match(problems.join('\n'), /gate 'lighthouse' is not declared by any pack/);
});

test('a gate declared by two packs is rejected', async () => {
  const problems = await problemsFor((p) => {
    p['kentico.brochure-site'].gates = { static: { runner: 'node', script: 'gates/static.mjs' } };
  });
  assert.match(problems.join('\n'), /gate 'static' is declared by both kentico.core and kentico.brochure-site/);
});

test('D-14 gate needs: the core packs declare them, and the round trip to the POC manifest drops them', async () => {
  const set = await loadPackSet();
  assert.deepEqual(set.gates.boot.needs, ['build']);
  assert.deepEqual(set.gates.design.needs, ['boot']);
  assert.deepEqual(set.gates.search.needs, ['boot']);
  assert.equal(set.gates.static.needs, undefined);
  assert.equal(JSON.stringify(asPoc(set)).includes('needs'), false);
});

test('a gate needing an undeclared gate, a later gate or a parallel gate is rejected', async () => {
  const problems = await problemsFor((p) => {
    const gates = p['kentico.core'].gates!;
    gates.static.needs = ['lighthouse'];
    gates.build.needs = ['smoke'];
    gates.chrome.needs = ['design'];
  });
  const text = problems.join('\n');
  assert.match(text, /gate 'static' needs gate 'lighthouse', which no pack declares/);
  assert.match(text, /gate 'build' needs 'smoke', which runs after it/);
  assert.match(text, /parallel gate 'chrome' needs parallel gate 'design'/);
});

test('two building packages in one group, a missing template and a backward dependency are rejected', async () => {
  const problems = await problemsFor((p) => {
    const [first, second, third] = p['kentico.brochure-site'].stages![0].workPackages;
    third.builds = true; // 02.3 shares group B with 02.2
    first.template = 'missing.md.tmpl';
    first.dependsOn = [second.id];
  });
  const text = problems.join('\n');
  assert.match(text, /group B has more than one building package \(02\.2, 02\.3\)/);
  assert.match(text, /template missing\.md\.tmpl of 02\.1 not found/);
  assert.match(text, /02\.1 \(group A\) depends on 02\.2 in group B/);
});

test('a pack that breaks its schema is rejected with the JSON path', async () => {
  const problems = await problemsFor((p) => {
    (p['kentico.brochure-site'].stages![0].workPackages[0] as unknown as Record<string, unknown>).owns = 'everything';
  });
  assert.match(problems.join('\n'), /kentico\.brochure-site\/pack\.json: \/stages\/0\/workPackages\/0\/owns must be equal to one of the allowed values/);
});

test('a missing required pack is reported', async () => {
  const problems = await problemsFor((p) => {
    p['kentico.brochure-site'].requires = ['kentico.core', 'kentico.forms'];
  });
  assert.match(problems.join('\n'), /kentico\.brochure-site requires pack 'kentico\.forms'/);
});
