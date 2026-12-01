// kfb model: the P2 loop ported from the POC's ingest/Invoke-ContentModel.ps1, with POC issue #3 fixed (D-22). Never
// real Claude: the POC's sample answers behind the Node stub, or an injected session that answers as a model would.
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';

import { prepareBrief } from '../../src/brief/adapters/index.ts';
import { confirmScope } from '../../src/brief/confirm.ts';
import { hashFile, isFile, loadBrief } from '../../src/brief/load.ts';
import { MODEL_RUN_DIR, ModelRefused, runModel } from '../../src/brief/model/run.ts';
import {
  checkModelStructure, normaliseModel, unmappedFamilies,
} from '../../src/brief/model/structure.ts';
import { runReadiness } from '../../src/brief/readiness/ready.ts';
import { main } from '../../src/cli/main.ts';
import type { IngestSessionOptions, SessionRecord } from '../../src/compile/session.ts';
import { quiet, readJsonFile } from './helpers.ts';
import { crawlProject, prepareCrawl } from './adapters/helpers.ts';
import { makeDemoBrief } from '../compile/helpers.ts';

type Json = Record<string, any>;

// ------------------------------------------------------------------------------------------- deterministic ---

const SCHEMA_MODEL = (): Json => ({
  schemaVersion: 1, kind: 'proposed-content-model', knowledge: { skill: 's', version: '0', officialSources: [] },
  requirements: { businessGoals: [], audiences: [], journeys: [], approach: 'a', channels: [], languages: [], assumptions: [], exclusions: [] },
  reusableFieldSchemas: [{ codeName: 'SEOData', fields: [{ codeName: 'MetaTitle', dataType: 'text' }] }],
  taxonomies: [],
  contentTypes: [
    { codeName: 'Acme.Article', reusableFieldSchemas: ['SEOData'], fields: [{ codeName: 'Title', dataType: 'text' }] },
    { codeName: 'Acme.ArticlePage', reusableFieldSchemas: ['SEOData'], fields: [{ name: 'Article', dataType: 'contentitemreference', required: true, formComponentConfiguration: { allowedContentTypes: ['Acme.Article'], minimumNumberOfSelectedItems: 1, maximumNumberOfSelectedItems: 1 } }] },
  ],
  relationships: [], pageBuilder: { templates: [], sections: [], widgets: [] }, rationale: [], evidence: [],
});

test('POC issue #3: a codeName-only model fails the validator rules and passes them once normalised', () => {
  const model = SCHEMA_MODEL();
  const before = checkModelStructure(model);
  // What koukovistas run 20261020-085555 saw: every name undefined, so duplicates, unknown schemas and unknown targets;
  // the schema (since POC af8653b) also requires the name.
  assert.deepEqual([...new Set(before.findings.map((f) => f.ruleId))].sort(), ['schema', 'schema-reference', 'selector-target', 'unique-content-type-names']);
  const normalised = normaliseModel(model);
  assert.deepEqual(normalised.renamed, ['reusableFieldSchemas[0]', 'reusableFieldSchemas[0].fields[0]', 'contentTypes[0]', 'contentTypes[0].fields[0]', 'contentTypes[1]']);
  assert.deepEqual(normalised.rejected, []);
  assert.equal(model.contentTypes[0].name, 'Acme.Article');
  assert.equal(model.contentTypes[0].codeName, 'Acme.Article', 'the codeName stays');
  const after = checkModelStructure(model, normalised);
  assert.deepEqual(after.findings, []);
  assert.equal(after.valid, true);
  assert.deepEqual(after.renamed, normalised.renamed);
});

test('an item with neither name nor codeName is rejected deterministically, and blocks like any finding', () => {
  const model = SCHEMA_MODEL();
  model.contentTypes[0].fields.push({ dataType: 'text' });
  model.contentTypes.push('Acme.Loose');
  const normalised = normaliseModel(model);
  assert.deepEqual(normalised.rejected.map((f) => [f.ruleId, f.path]), [['item-name', 'contentTypes[0].fields[1]'], ['item-name', 'contentTypes[2]']]);
  const report = checkModelStructure(model, normalised);
  assert.equal(report.valid, false);
  assert.ok(report.blocking >= 2);
});

test('selector findings alone do not block: the post-loop repair handles them', () => {
  const model = SCHEMA_MODEL();
  normaliseModel(model);
  delete model.contentTypes[1].fields[0].formComponentConfiguration.maximumNumberOfSelectedItems;
  const report = checkModelStructure(model);
  assert.deepEqual(report.findings.map((f) => f.ruleId), ['selector-limits']);
  assert.equal(report.blocking, 0);
  assert.equal(report.valid, false);
});

test('MODEL-GATE families: only repeating families, matched by stem or exemplar, ignoring case', () => {
  const families = {
    home: { kind: 'single', exemplars: ['/'] },
    'journal-article': { kind: 'detail', exemplars: ['/journal/opening'] },
    'services-detail': { kind: 'detail', exemplars: ['/services/consulting'] },
    'team-listing': { kind: 'listing', exemplars: ['/team'] },
  };
  assert.deepEqual(unmappedFamilies(families, '{"name":"Northwind.JournalPost","evidence":["/services/consulting"]}'), ['team-listing']);
});

// ---------------------------------------------------------------------------------------------- the loop ---

function sessionRecord(options: IngestSessionOptions, cost = 2): SessionRecord {
  return {
    label: options.label, sessionId: options.resumeSessionId ?? `session-${options.label}`, model: 'opus', effort: 'high', terminalStateClass: 'completed',
    exitCode: 0, wallClockSeconds: 3, numTurns: 1, totalCostUsd: cost, answerChars: 100, retried: false, resumedSessionId: options.resumeSessionId ?? null,
    promptFile: options.promptFile, destination: options.destination, stdoutFile: '', stderrFile: '', stub: false,
  };
}

/** Stands in for the P2 sessions: answers per label with `answers[label](prompt)`, records each call. */
function fakeSessions(answers: Record<string, (prompt: string) => unknown>) {
  const calls: { options: IngestSessionOptions; prompt: string }[] = [];
  const runSession = async (options: IngestSessionOptions): Promise<SessionRecord> => {
    const prompt = await readFile(options.promptFile, 'utf8');
    calls.push({ options, prompt });
    const answer = answers[options.label];
    if (!answer) throw new Error(`unexpected session ${options.label}`);
    await mkdir(path.dirname(options.destination), { recursive: true });
    await writeFile(options.destination, `${JSON.stringify(answer(prompt), null, 2)}\n`, 'utf8');
    return sessionRecord(options);
  };
  return { calls, runSession };
}

const REVIEW_OK = { schemaVersion: 1, kind: 'content-model-review', pass: 1, needsRevision: false, verdict: 'grounded', findings: [{ severity: 'minor', subject: 'x', finding: 'polish' }] };

/** A crawled brief whose Markdown model could not be mapped (the R-04 follow-up), and its draft model. */
async function crawlBriefNeedingModel(t: Parameters<typeof crawlProject>[0]): Promise<{ brief: string; draft: Json }> {
  const { root, project } = await crawlProject(t);
  const modelFile = path.join(project, 'content-model.md');
  await writeFile(modelFile, (await readFile(modelFile, 'utf8')).replace('(`Northwind.Image`, max 1) | no | Landscape', '(`Northwind.Image`) | no | Landscape'), 'utf8');
  const brief = path.join(root, 'brief');
  await prepareCrawl(brief, project);
  const draft = (await readJsonFile(path.join(brief, 'sources', 'crawl', 'content-model.draft.json'))).model as Json;
  return { brief, draft };
}

/** The draft as a revision pass broke it in koukovistas run 20261020-085555: every type and schema keyed by codeName. */
function toCodeNames(model: Json): Json {
  const copy = structuredClone(model);
  for (const key of ['contentTypes', 'reusableFieldSchemas']) {
    for (const item of copy[key] ?? []) {
      item.codeName = item.name;
      delete item.name;
    }
  }
  return copy;
}

/** Answers a P2-limits prompt with 0..1 for every field it lists, as the modeler would. */
function limitsAnswer(prompt: string): unknown {
  const listed = JSON.parse(/```json\n([\s\S]*?)\n```/.exec(prompt)![1]) as { name: string; field: string }[];
  return { kind: 'selector-limits', fields: listed.map((f) => ({ name: f.name, field: f.field, minimumNumberOfSelectedItems: 0, maximumNumberOfSelectedItems: 1 })) };
}

test('kfb model on a crawled brief: structure fed forward, selector limits repaired, R-04 cleared, answers cached', async (t) => {
  const { brief, draft } = await crawlBriefNeedingModel(t);
  const before = (await runReadiness(brief)).report;
  assert.ok(before.findings.some((f) => f.check === 'R-04' && f.severity === 'blocker' && /could not be mapped faithfully/.test(f.message)));

  // Pass 1 keys everything by codeName (normalised) and leaves a field without any name (rejected); pass 2 fixes the
  // field but still lacks a selector maximum, which the repair turn supplies.
  const broken = toCodeNames(draft);
  broken.contentTypes[0].fields.push({ dataType: 'text', caption: 'nameless' });
  const sessions = fakeSessions({
    'P2-modeler-01': () => broken,
    'P2-verifier-01': () => REVIEW_OK,
    'P2-modeler-02': () => draft,
    'P2-verifier-02': () => REVIEW_OK,
    'P2-limits-02': limitsAnswer,
  });
  const result = await runModel(brief, { runSession: sessions.runSession });

  assert.deepEqual(sessions.calls.map((c) => c.options.label), ['P2-modeler-01', 'P2-verifier-01', 'P2-modeler-02', 'P2-verifier-02', 'P2-limits-02']);
  const [modeler1, verifier1, modeler2, , limits] = sessions.calls;
  // The POC's prompts, rendered by its own render-prompt.mjs, with the brief's evidence injected.
  assert.match(modeler1.prompt, /^# Role: content modeler/);
  assert.match(modeler1.prompt, /sources\/crawl\/content-model\.draft\.json/, 'the draft is adapter evidence');
  assert.match(modeler1.prompt, /content-model\/docs\/content-model\.md/);
  assert.doesNotMatch(modeler1.prompt, /_\(no adapter model/);
  assert.match(modeler1.prompt, /_\(first pass: the structural validator has not run yet\)_/, 'a first pass has no report yet');
  assert.match(modeler1.prompt, /#### `page-001`/, 'page copy reaches PAGE_EXEMPLARS');
  // The verifier sees the normalised draft.
  assert.match(verifier1.prompt, /"name": "Northwind\./);
  // Pass 2 gets the structural findings beside the verifier's review, in the POC prompt's STRUCTURE_REPORT slot.
  assert.match(modeler2.prompt, /### Structural validator report on your previous draft/);
  assert.match(modeler2.prompt, /"ruleId": "item-name"/);
  assert.match(modeler2.prompt, /"path": "contentTypes\[0\]\.fields\[\d+\]"/);
  assert.match(modeler2.prompt, /"renamed": \[\s+"reusableFieldSchemas\[0\]",\s+"contentTypes\[0\]"/);
  assert.ok(modeler2.prompt.indexOf('Structural validator report') < modeler2.prompt.lastIndexOf('\n## Output\n'));
  // The repair resumes the last modeler session, with the POC's prompt.
  assert.equal(limits.options.resumeSessionId, 'session-P2-modeler-02');
  assert.match(limits.prompt, /^# Selector limits for the content model you proposed/);
  for (const call of sessions.calls) assert.equal(call.options.settings?.model, 'opus');

  assert.equal(result.passed, true);
  assert.equal(result.converged, true);
  assert.equal(result.passes, 2);
  assert.equal(result.structurallyValid, true);
  assert.deepEqual(result.unmappedFamilies, []);
  assert.deepEqual(result.selectorRepair, { fields: 1, applied: 1, remaining: 0, unmatched: 0 });
  assert.equal(result.totalCostUsd, 10);
  assert.equal(result.written, true);
  assert.deepEqual(result.files, { model: 'content-model/model.json', validation: 'content-model/VALIDATION.json', gate: 'content-model/MODEL-GATE.json', overview: 'content-model/OVERVIEW.html' });
  const structure1 = await readJsonFile(path.join(brief, MODEL_RUN_DIR, 'content-model', 'responses', 'structure-01.json'));
  assert.ok(structure1.renamed.length >= 8);
  assert.ok(structure1.blocking >= 1);

  // The brief: the model, its gate bound to it, agentic provenance, the follow-up done.
  const loaded = await loadBrief(brief);
  assert.deepEqual(loaded.problems, []);
  assert.equal(loaded.manifest.sections.contentModel.status, 'present');
  assert.equal(loaded.manifest.sections.contentModel._prov!.method, 'agentic');
  assert.equal(loaded.manifest.sections.contentModel._prov!.confidence, 'medium');
  const gate = await readJsonFile(path.join(brief, 'content-model', 'MODEL-GATE.json'));
  assert.equal(gate.passed, true);
  assert.equal(gate.modelSha256, await hashFile(path.join(brief, 'content-model', 'model.json')));
  assert.equal((await readJsonFile(path.join(brief, 'content-model', 'VALIDATION.json'))).valid, true);
  assert.match(await readFile(path.join(brief, 'content-model', 'OVERVIEW.html'), 'utf8'), /<html/i);
  assert.equal(loaded.sources!.sources[0].followUps![0].done, true);

  // R-04 clears: only the detected language is left for the owner.
  await confirmScope(brief, { languages: ['none'] });
  const after = (await runReadiness(brief)).report;
  assert.deepEqual(after.findings.filter((f) => f.severity === 'blocker'), []);
  assert.equal(after.verdict, 'ready');
  assert.ok(after.findings.some((f) => f.check === 'R-04' && /passed its MODEL-GATE/.test(f.message)));

  // A rerun on the unchanged brief pays nothing: every answer comes from compiled/cache.
  const rerun = await runModel(brief, { runSession: async (options) => { throw new Error(`no session expected, got ${options.label}`); } });
  assert.deepEqual(rerun.phases.map((p) => [p.label, p.status]), [['P2-modeler-01', 'cached'], ['P2-verifier-01', 'cached'], ['P2-modeler-02', 'cached'], ['P2-verifier-02', 'cached'], ['P2-limits-02', 'cached']]);
  assert.equal(rerun.totalCostUsd, 0);
  assert.equal(rerun.passed, true);
});

test('the modeler sees a staged import\'s notes (PROVENANCE.md) and the menus', async (t) => {
  const { brief } = await crawlBriefNeedingModel(t);
  const staged = path.join(path.dirname(brief), 'staging-notes');
  await mkdir(staged, { recursive: true });
  await writeFile(path.join(staged, 'STAGED.json'), '{ "schemaVersion": 1, "source": "jekyll" }\n', 'utf8');
  await writeFile(path.join(staged, 'PROVENANCE.md'), '# Provenance\n\nTalks are items on /talks/: title, event, date, video URL (7 of them).\n', 'utf8');
  await prepareBrief(brief, { source: `staged:${staged}` });
  const sessions = fakeSessions({ 'P2-modeler-01': () => ({}), 'P2-verifier-01': () => REVIEW_OK });
  await runModel(brief, { runSession: sessions.runSession, maxVerifierPass: 1 }).catch(() => undefined);
  const modeler1 = sessions.calls.find((c) => c.options.label === 'P2-modeler-01')!;
  assert.match(modeler1.prompt, /Talks are items on \/talks\/: title, event, date, video URL/);
  assert.match(modeler1.prompt, /sources\/staged\/PROVENANCE\.md/);
  assert.match(modeler1.prompt, /"menus": \[/);
});

test('copy the exemplars leave out or cut short reaches the modeler whole, and both sessions are told it exists', async (t) => {
  const { brief } = await crawlBriefNeedingModel(t);
  // A long page: the pinned renderer shows at most 6000 characters of an exemplar, and one page per family.
  const pages = path.join(brief, 'content', 'pages');
  const long = path.join(pages, 'about', 'en-US.md');
  await writeFile(long, `${await readFile(long, 'utf8')}\n\n${'A long answer about the studio. '.repeat(250)}\n\nTAIL-MARKER-OF-THE-ABOUT-PAGE\n`, 'utf8');
  const sessions = fakeSessions({ 'P2-modeler-01': () => ({}), 'P2-verifier-01': () => REVIEW_OK });
  await runModel(brief, { runSession: sessions.runSession, maxVerifierPass: 1 }).catch(() => undefined);
  const modeler1 = sessions.calls.find((c) => c.options.label === 'P2-modeler-01')!;
  const verifier1 = sessions.calls.find((c) => c.options.label === 'P2-verifier-01');
  assert.match(modeler1.prompt, /"pageCopy": \[/);
  assert.match(modeler1.prompt, /TAIL-MARKER-OF-THE-ABOUT-PAGE/, 'the cut-off end of the page is in the model evidence');
  assert.match(modeler1.prompt, /Do not treat their copy as missing/);
  if (verifier1) assert.match(verifier1.prompt, /Do not treat their copy as missing/);
});

test('a family no type mentions fails the gate (exit 1) and readiness R-04 blocks on it', async (t) => {
  const { brief, draft } = await crawlBriefNeedingModel(t);
  const siteMap = async () => readJsonFile(path.join(brief, MODEL_RUN_DIR, 'discovery', 'SITE-MAP.json'));
  // Strip every mention of the services (a repeating detail family) from a model that is otherwise valid.
  const text = JSON.stringify(draft).replace(/services?/gi, 'Offering').replace(/consulting|training/gi, 'x');
  const model = JSON.parse(text);
  for (const type of model.contentTypes) for (const field of type.fields ?? []) {
    if (['contentitemreference', 'webpages', 'taxonomy'].includes(field.dataType)) {
      field.formComponentConfiguration = { ...(field.formComponentConfiguration ?? {}), minimumNumberOfSelectedItems: 0, maximumNumberOfSelectedItems: 1 };
      field.required = false;
    }
  }
  const sessions = fakeSessions({ 'P2-modeler-01': () => model, 'P2-verifier-01': () => REVIEW_OK });
  const result = await runModel(brief, { runSession: sessions.runSession });
  const families = Object.keys((await siteMap()).families);
  assert.ok(families.includes('services-detail'), `the crawl fixture has a services detail family (${families.join(', ')})`);
  assert.equal(result.passed, false);
  assert.equal(result.structurallyValid, true);
  assert.ok(result.unmappedFamilies.includes('services-detail'));
  await confirmScope(brief, { languages: ['none'] });
  const report = (await runReadiness(brief)).report;
  assert.ok(report.findings.some((f) => f.check === 'R-04' && f.severity === 'blocker' && /repeating page families: .*services-detail/.test(f.message)));
  assert.equal(report.verdict, 'not-ready');
});

test('a dry run reads the POC samples behind the stub and writes nothing into the brief', async (t) => {
  const brief = await makeDemoBrief(t);
  const manifestBefore = await readFile(path.join(brief, 'brief.json'), 'utf8');
  const modelBefore = await readFile(path.join(brief, 'content-model', 'model.json'), 'utf8');
  // The demo brief's model came from its source, so a new proposal must be asked for.
  await assert.rejects(runModel(brief, { dryRun: true }), ModelRefused);

  const result = await runModel(brief, { dryRun: true, replace: true });
  assert.equal(result.dryRun, true);
  assert.equal(result.written, false);
  assert.deepEqual(result.files, { model: null, validation: null, gate: null, overview: null });
  assert.deepEqual(result.phases.map((p) => [p.label, p.status, p.stub]), [['P2-modeler-01', 'sample', true], ['P2-verifier-01', 'sample', true]]);
  assert.equal(result.converged, true, 'the POC sample review asks for no revision');
  assert.equal(result.passes, 1);
  assert.equal(result.contentTypes, 10);
  assert.equal(result.totalCostUsd, 0);
  assert.equal(await readFile(path.join(brief, 'brief.json'), 'utf8'), manifestBefore);
  assert.equal(await readFile(path.join(brief, 'content-model', 'model.json'), 'utf8'), modelBefore);
  assert.equal(isFile(path.join(brief, 'content-model', 'MODEL-GATE.json')), false);
  const run = path.join(brief, MODEL_RUN_DIR);
  for (const file of ['content-model/artifacts/CONTENT-MODEL.json', 'content-model/artifacts/VALIDATION.json', 'content-model/artifacts/MODEL-GATE.json', 'sessions/P2-modeler-01.result.json', 'prompts/P2-modeler-01.prompt.md', 'prompts/P2-verifier-01.prompt.md']) {
    assert.equal(isFile(path.join(run, ...file.split('/'))), true, file);
  }
  assert.match(result.warnings.join('\n'), /dry run: the answers are the POC's samples/);
});

test('--verify-only normalises a codeName-only model in place and runs the verifier alone', async (t) => {
  const brief = await makeDemoBrief(t);
  // The schema requires `name` (POC af8653b), so a ready brief carries one; the owner then swaps in a codeName-only model.
  const modelPath = path.join(brief, 'content-model', 'model.json');
  const supplied = await readJsonFile(modelPath);
  supplied.contentTypes = supplied.contentTypes.map(({ name, ...type }: { name: string }) => ({ codeName: name, ...type }));
  await writeFile(modelPath, `${JSON.stringify(supplied, null, 2)}
`, 'utf8');
  const sessions = fakeSessions({ 'P2-verifier-01': () => REVIEW_OK });
  const result = await runModel(brief, { verifyOnly: true, runSession: sessions.runSession });
  assert.deepEqual(sessions.calls.map((c) => c.options.label), ['P2-verifier-01']);
  assert.match(sessions.calls[0].prompt, /"name": "Northwind\.Page"/);
  assert.equal(result.mode, 'verify-only');
  assert.deepEqual(result.normalised, ['contentTypes[0]']);
  assert.equal(result.passed, true);
  const model = await readJsonFile(path.join(brief, 'content-model', 'model.json'));
  assert.equal(model.contentTypes[0].name, 'Northwind.Page');
  const { manifest } = await loadBrief(brief);
  assert.notEqual(manifest.sections.contentModel._prov?.method, 'agentic', 'the supplied model keeps its provenance');
  assert.match(manifest.sections.contentModel._prov?.note ?? '', /copied codeName into name on 1 item/);
});

test('kfb model --json: one object on stdout, exit codes 0/1/2', async (t) => {
  const brief = await makeDemoBrief(t);
  const ok = await quiet(() => main(['model', '--brief', brief, '--dry-run', '--replace', '--json']));
  assert.equal(ok.value, 0);
  const output = JSON.parse(ok.out);
  assert.equal(output.schemaVersion, 1);
  assert.equal(output.kind, 'kfb-model');
  assert.equal(output.exitCode, 0);
  assert.equal(output.error, null);
  assert.equal(output.passed, true);
  assert.match(ok.err, /pass 1/, 'progress goes to stderr');

  const refused = await quiet(() => main(['model', '--brief', brief, '--dry-run', '--json']));
  assert.equal(refused.value, 1);
  assert.match(JSON.parse(refused.out).error, /^refused: the brief already has a supplied content-model\/model\.json/);

  const usage = await quiet(() => main(['model', '--json']));
  assert.equal(usage.value, 2);
  assert.deepEqual(Object.keys(JSON.parse(usage.out)).sort(), ['brief', 'error', 'exitCode', 'kind', 'schemaVersion']);
  const unknown = await quiet(() => main(['model', '--brief', brief, '--bogus']));
  assert.equal(unknown.value, 2);
  assert.match(unknown.err, /Usage:/);
});
