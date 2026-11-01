// kfb compile's stage 07 (forms): the inventory comes from the brief's forms section or from the forms on its design
// reference pages, write-forms-delta.mjs writes the delta, and the assembled stage passes the same checks as the rest.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { compileBrief } from '../../src/brief/compile.ts';
import { fitFormsDocuments } from '../../src/compile/compile.ts';
import { readJson, writeJson } from '../../src/brief/load.ts';
import { runReadiness } from '../../src/brief/readiness/ready.ts';
import type { BriefManifest } from '../../src/brief/types.ts';
import { buildInventory, detectPage } from '../../src/forms/detect.ts';
import { FORMS_FEATURE_DIR } from '../../src/forms/feature.ts';
import { PACKS_DIR } from '../../src/packs/loader.ts';
import { WORKSPACE_TOOLS } from '../../src/pipeline/stage.ts';
import { validateStageSpec, type StageSpec } from '../../src/spec/validate.ts';
import { expandPromptTemplateFile } from '../../src/template/expand.ts';
import { testPromptSymmetry } from '../../src/template/symmetry.ts';
import { newPromptValueMap, setPromptValue } from '../../src/template/values.ts';
import { readJsonFile } from '../brief/helpers.ts';
import { CONTACT } from '../forms/fixtures.ts';
import { DEMO_SAMPLES, makeDemoBrief } from './helpers.ts';

const FORM = `<section class="enquiry"><h2>Send us a message</h2><p>We answer within two working days.</p>
  <form action="/contact" method="post">
    <label for="name">Your name *</label><input id="name" name="name" required>
    <label for="email">Email</label><input id="email" type="email" name="email" required>
    <label for="visit">Preferred visit date</label><input id="visit" type="date" name="visit">
    <label for="message">Message</label><textarea id="message" name="message"></textarea>
    <button type="submit">Send</button>
  </form></section>`;

async function formsStage(brief: string): Promise<{ spec: StageSpec & { forms?: Record<string, unknown> }; dir: string }> {
  const dir = path.join(brief, 'compiled', 'stages', '07-forms');
  return { spec: await readJsonFile(path.join(dir, 'stage-spec.json')), dir };
}

test('a form on a design reference page becomes an enabled stage 07 that passes the stage checks', async (t) => {
  const brief = await makeDemoBrief(t);
  const contact = path.join(brief, 'design', 'reference', 'contact.html');
  await writeFile(contact, (await readFile(contact, 'utf8')).replace('</main>', `${FORM}</main>`), 'utf8');
  await runReadiness(brief);

  const { record } = await compileBrief(brief, { dryRun: true, responsesDir: DEMO_SAMPLES });
  assert.deepEqual(record!.forms, { source: 'detected', forms: 1, external: 0, briefed: false });
  const { spec, dir } = await formsStage(brief);
  assert.equal(spec.enabled, true);
  assert.deepEqual(validateStageSpec(spec).errors, []);
  assert.equal(record!.stages.find((s) => s.stageId === '07-forms')?.checks.passed, true);
  const forms = spec.forms as { items: { codeName: string; placement: string; routeKeys: string[]; fields: { name: string; required: boolean }[]; unsupportedFields: { label: string }[] }[]; notifications: string };
  assert.equal(forms.notifications, 'placeholder');
  assert.deepEqual(forms.items.map((f) => [f.codeName, f.placement, f.routeKeys]), [['NorthwindSendUsAMessage', 'page', ['contact']]]);
  assert.deepEqual(forms.items[0].fields.map((f) => [f.name, f.required]), [['YourName', true], ['Email', true], ['Message', false]]);
  assert.deepEqual(forms.items[0].unsupportedFields.map((f) => f.label), ['Preferred visit date']);
  assert.ok(spec.contentModelDocs.includes('forms.md'));
  assert.match(await readFile(path.join(dir, 'build_resources', 'content_model', 'forms.md'), 'utf8'), /## Send us a message \(`NorthwindSendUsAMessage`\)/);
  assert.ok(spec.acceptance.every((item) => /^A-07-\d{2}$/.test(item.id)));
  assert.ok(spec.acceptance.some((item) => item.gate === 'forms' && item.check === 'formSubmits(NorthwindSendUsAMessage)'));

  // The pack's prompts render from this spec with every slot filled; the builder's names every input (renderStage).
  const values = newPromptValueMap(spec, { WORKSPACE_TOOLS });
  setPromptValue(values, 'WP_ID', '07.1');
  setPromptValue(values, 'WP_NAME', 'forms');
  for (const template of ['package-forms.md.tmpl', 'requirements.md.tmpl']) {
    const rendered = await expandPromptTemplateFile(path.join(PACKS_DIR, 'kentico.forms', template), { values, spec });
    assert.equal(/\{\{[^}]*\}\}/.test(rendered), false, `${template} has an unfilled slot`);
    if (template === 'package-forms.md.tmpl') assert.deepEqual(testPromptSymmetry(rendered, spec, template), []);
    assert.match(rendered, template === 'package-forms.md.tmpl' ? /"codeName": "NorthwindSendUsAMessage"/ : /A-07-01/);
  }
});

test('the brief\'s forms section and owner brief win over detection', async (t) => {
  const brief = await makeDemoBrief(t);
  const inventory = buildInventory([detectPage(CONTACT, 'https://northwind.example/contact')], {
    prefix: 'Northwind', routeKeyByUrl: new Map([['https://northwind.example/contact', 'contact']]),
  });
  await mkdir(path.join(brief, ...FORMS_FEATURE_DIR.split('/')), { recursive: true });
  await writeJson(path.join(brief, ...FORMS_FEATURE_DIR.split('/'), 'pack.json'), { schemaVersion: 1, id: 'kentico.forms', data: { inventory } });
  await writeFile(path.join(brief, ...FORMS_FEATURE_DIR.split('/'), 'FORMS-BRIEF.md'), 'Contact form submissions go to the web team.\n', 'utf8');
  const manifest = await readJson<BriefManifest>(path.join(brief, 'brief.json'));
  manifest.features.push({ id: 'kentico.forms' });
  await writeJson(path.join(brief, 'brief.json'), manifest);
  await runReadiness(brief);

  const { record } = await compileBrief(brief, { dryRun: true, responsesDir: DEMO_SAMPLES });
  assert.deepEqual(record!.forms, { source: 'brief', forms: 1, external: 1, briefed: true });
  const { spec } = await formsStage(brief);
  const forms = spec.forms as { items: { codeName: string }[]; notifications: string; external: { host: string }[] };
  assert.equal(forms.notifications, 'briefed');
  assert.deepEqual(forms.items.map((f) => f.codeName), ['NorthwindContactForm']);
  assert.deepEqual(forms.external.map((e) => e.host), ['acme.typeform.com']);
  assert.equal(record!.stages.find((s) => s.stageId === '07-forms')?.checks.passed, true);
});

test('a brief whose pages have no form compiles stage 07 disabled', async (t) => {
  const brief = await makeDemoBrief(t);
  const { record } = await compileBrief(brief, { dryRun: true, responsesDir: DEMO_SAMPLES });
  assert.deepEqual(record!.forms, { source: 'detected', forms: 0, external: 0, briefed: false });
  const { spec } = await formsStage(brief);
  assert.equal(spec.enabled, false);
  assert.equal(spec.disabledReason, 'no data-entry form was found on the captured pages');
});

test('a stage 07 document set over the cap stops naming the largest carried documents, never forms.md', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'kfb-fit-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const docs = path.join(dir, 'build_resources', 'content_model');
  await mkdir(docs, { recursive: true });
  const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i}`).join('\n');
  await writeFile(path.join(docs, 'forms.md'), lines(700));
  await writeFile(path.join(docs, 'content-items.md'), lines(480));
  await writeFile(path.join(docs, 'content-types.md'), lines(270));
  await writeFile(path.join(docs, 'content-model.md'), lines(60));
  await writeJson(path.join(dir, 'stage-spec.json'), { contentModelDocs: ['forms.md', 'content-items.md', 'content-types.md', 'content-model.md'], notes: [] });
  assert.deepEqual(await fitFormsDocuments(dir), ['content-items.md']);
  const spec = await readJsonFile<StageSpec>(path.join(dir, 'stage-spec.json'));
  assert.deepEqual(spec.contentModelDocs, ['forms.md', 'content-types.md', 'content-model.md']);
  assert.match((spec.notes as string[]).at(-1)!, /content-items\.md \(still in content_model\/\)/);
  assert.deepEqual(await fitFormsDocuments(dir), []);
});
