// kfb compile for a decomposed brief: the golden dry run on fixtures/demo-3page, the POC comparison, sessions and the
// answer cache, the trim turn, and kfb build --brief afterwards. Never real Claude: sample answers, the Node stub, or
// an injected session.
import assert from 'node:assert/strict';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';

import { compileBrief, CompileFailed, CompileRefused, formatStagePlan, resolveBriefStages } from '../../src/brief/compile.ts';
import { computeBriefHash, isFile, loadBrief } from '../../src/brief/load.ts';
import { runReadiness } from '../../src/brief/readiness/ready.ts';
import { checkStageFolder } from '../../src/brief/readiness/stage-checks.ts';
import { resolveBriefBuildOptions } from '../../src/cli/commands/build.ts';
import { main } from '../../src/cli/main.ts';
import type { IngestSessionOptions, SessionRecord } from '../../src/compile/session.ts';
import { validateStageSpec, type StageSpec } from '../../src/spec/validate.ts';
import { confirmScope } from '../../src/brief/confirm.ts';
import { prepareBrief } from '../../src/brief/prepare-poc-run.ts';
import { makeDemoRun, quiet, readJsonFile, tempDir } from '../brief/helpers.ts';
import { DEMO_SAMPLES, makeDemoBrief, POC_DEMO_GOLDEN } from './helpers.ts';

const STAGES = ['02-brochure_site', '03-localization', '04-multi_channel', '05-integrations', '06-admin_localization', '07-forms', '08-migration'];

async function stageSpec(brief: string, stageId: string): Promise<StageSpec> {
  return readJsonFile<StageSpec>(path.join(brief, 'compiled', 'stages', stageId, 'stage-spec.json'));
}

/** A sample answer as the JSON object a spec or delta writer replies with. */
async function answerJson(label: string, edit?: (answer: { stageSpec: Record<string, unknown>; documents: Record<string, string> }) => void): Promise<string> {
  const dir = path.join(DEMO_SAMPLES, label === 'P4' ? 'P4-spec-writer' : label);
  const documents: Record<string, string> = {};
  const docs = path.join(dir, 'documents');
  for (const file of isFile(path.join(dir, 'stageSpec.json')) ? await readdir(docs).catch(() => []) : []) documents[file] = await readFile(path.join(docs, file), 'utf8');
  const answer = { stageSpec: await readJsonFile(path.join(dir, 'stageSpec.json')), documents };
  edit?.(answer);
  return JSON.stringify(answer, null, 2);
}

/** Stands in for a real session: answers with the demo sample, as a model would, and records the call. */
function fakeSessions(edits: Record<string, (answer: { stageSpec: Record<string, unknown>; documents: Record<string, string> }) => void> = {}) {
  const calls: IngestSessionOptions[] = [];
  const runSession = async (options: IngestSessionOptions): Promise<SessionRecord> => {
    calls.push(options);
    const base = options.label.replace(/-trim$/, '');
    await mkdir(path.dirname(options.destination), { recursive: true });
    await writeFile(options.destination, await answerJson(base, options.label.endsWith('-trim') ? undefined : edits[base]), 'utf8');
    return {
      label: options.label, sessionId: options.resumeSessionId ?? `session-${options.label}`, model: 'opus', effort: 'high', terminalStateClass: 'completed',
      exitCode: 0, wallClockSeconds: 2, numTurns: 1, totalCostUsd: 1.25, answerChars: 100, retried: false, resumedSessionId: options.resumeSessionId ?? null,
      promptFile: options.promptFile, destination: options.destination, stdoutFile: '', stderrFile: '', stub: false,
    };
  };
  return { calls, runSession };
}

test('golden: a decomposed demo brief compiles in a dry run into stage folders that pass the stage checks', async (t) => {
  const brief = await makeDemoBrief(t);
  const result = await compileBrief(brief, { dryRun: true, responsesDir: DEMO_SAMPLES });
  assert.equal(result.mode, 'compiled');
  assert.equal(result.written, true);
  const record = result.record!;
  assert.equal(record.ok, true);
  assert.equal(record.dryRun, true);
  assert.equal(record.totalCostUsd, 0);
  assert.equal(record.briefHash, await computeBriefHash(brief));
  assert.deepEqual(record.phases.map((p) => [p.label, p.status]), [['P3', 'supplied'], ['P4', 'sample'], ['P5-03', 'sample'], ['P5-04', 'sample'], ['P5-05', 'sample'], ['P5-06', 'sample']]);
  // Each sample phase still ran a stub session, so the session plumbing is exercised for $0.
  for (const phase of record.phases.slice(1)) {
    assert.equal(phase.stub, true);
    assert.equal(isFile(path.join(brief, 'compiled', 'shim-run', 'sessions', `${phase.label}.result.json`)), true);
    assert.match(phase.promptSha256!, /^[0-9a-f]{64}$/);
  }
  assert.deepEqual(Object.keys(record.sectionHashes).sort(), ['content', 'contentModel', 'conventions', 'design', 'instructions', 'project', 'scope', 'sitemap']);

  assert.deepEqual((await readdir(path.join(brief, 'compiled', 'stages'))).sort(), STAGES);
  for (const stageId of STAGES) {
    const dir = path.join(brief, 'compiled', 'stages', stageId);
    const spec = await stageSpec(brief, stageId);
    assert.deepEqual(validateStageSpec(spec).errors, [], stageId);
    assert.equal(isFile(path.join(dir, 'CHECKS.json')), true);
    if (spec.enabled === false) continue;
    // The readiness stage checks (the POC preflight, ported) pass on every stage that is built.
    const blockers = (await checkStageFolder(dir, spec)).flatMap((c) => c.findings.filter((f) => f.severity === 'blocker').map((f) => `${c.id}: ${f.evidence}`));
    assert.deepEqual(blockers, [], stageId);
    assert.equal((await readJsonFile(path.join(dir, 'CHECKS.json'))).passed, true, stageId);
  }
  assert.equal((await stageSpec(brief, '03-localization')).enabled, false);
  assert.equal((await stageSpec(brief, '04-multi_channel')).disabledReason, 'the owner decided there is no second channel');
  // Not an ingest: nothing to migrate beyond the designed pages.
  assert.equal((await stageSpec(brief, '08-migration')).disabledReason, 'The migration covers the designed pages only (no-ingest-source).');
  assert.deepEqual(record.stages.filter((s) => s.enabled).map((s) => s.stageId), ['02-brochure_site', '05-integrations', '06-admin_localization']);

  // The copy keeps its original file names; the supplied conventions travel to where step 01 copies them from.
  assert.deepEqual((await readdir(path.join(brief, 'compiled', 'stages', '02-brochure_site', 'build_resources', 'content_source'))).sort(), ['about.md', 'contact.md', 'home.md']);
  assert.equal(await readFile(path.join(brief, 'compiled', 'agent-resources', 'design-conventions', 'SKILL.md'), 'utf8'), await readFile(path.join(brief, 'design', 'conventions.md'), 'utf8'));
  const tokens = await readJsonFile(path.join(brief, 'compiled', 'stages', '02-brochure_site', 'build_resources', 'html_design', 'DESIGN-TOKENS.json'));
  assert.equal(JSON.stringify(tokens).includes('_prov'), false);

  // The design token bar is a blocker on every built stage that runs the design gate; 06 does not run it.
  const tokenBar = (spec: StageSpec) => spec.acceptance.filter((a) => a.gate === 'design' && a.check === 'token-bar');
  for (const stageId of ['02-brochure_site', '05-integrations']) assert.deepEqual(tokenBar(await stageSpec(brief, stageId)).map((a) => a.severity), ['blocker']);
  assert.deepEqual(tokenBar(await stageSpec(brief, '06-admin_localization')), []);

  assert.match(formatStagePlan(result), /02-brochure_site\s+build\s+3 route\(s\), 2 design file\(s\), 14 acceptance check\(s\); 9 check\(s\) passed/);
  assert.match(formatStagePlan(result), /03-localization\s+skip\s+no additional language/);
});

test('POC comparison: the same brief through the POC ingest at 2e335ae differs only where the brief or an owner decision wins', async (t) => {
  // test/compile/golden/poc-demo-3page/*.stage-spec.json were written by the POC itself: the shim of this brief, a copy
  // of the POC's ingest with these samples in its test/samples, `Invoke-Ingest.ps1 -RunId <shim> -Phase spec`, then
  // `-Phase assemble` (README.md beside them). Every difference below is deliberate:
  //   1. a design/token-bar acceptance item, blocker (owner decision 2026-10-20; the POC's gate fell back to minor);
  //   2. the brief's parentRouteKey and slug are the tree (the POC re-derived them from URL paths: null and none);
  //   3. stages 03-06 keep stage 02's page types and titles (the POC re-read its pre-P4 route skeleton there, so its
  //      later stages named page types stage 02 never created and went back to titles stage 02 had replaced:
  //      Kentico/xbyk-foundation-poc#15, src/compile/carry-routes.ts).
  //   4. the home page has a page type of its own, Northwind.HomePage, in every stage, and stage 02 carries two minor
  //      ci-xml acceptance items for it and for language flags (src/compile/home-type.ts).
  const brief = await makeDemoBrief(t);
  await compileBrief(brief, { dryRun: true, responsesDir: DEMO_SAMPLES });
  const stage02 = await readJsonFile<StageSpec>(path.join(POC_DEMO_GOLDEN, '02-brochure_site.stage-spec.json'));
  for (const stageId of ['02-brochure_site', '03-localization', '05-integrations', '06-admin_localization']) {
    const node = await stageSpec(brief, stageId);
    const poc = await readJsonFile<StageSpec>(path.join(POC_DEMO_GOLDEN, `${stageId}.stage-spec.json`));
    if (['02-brochure_site', '05-integrations'].includes(stageId)) {
      const added = node.acceptance.pop()!;
      assert.equal(added.check, 'token-bar', stageId);
    }
    if (stageId === '02-brochure_site') {
      const admin = node.acceptance.filter((a) => a.gate === 'ci-xml' && ['homePageType', 'languageFlags'].includes(String(a.check)));
      assert.deepEqual(admin.map((a) => [a.check, a.severity]), [['homePageType', 'minor'], ['languageFlags', 'minor']]);
      node.acceptance = node.acceptance.filter((a) => !admin.includes(a));
    }
    poc.routes[0].variants['en-US'].slug = '';
    poc.routes[1].parentRouteKey = 'home';
    poc.routes[2].parentRouteKey = 'home';
    if (stageId === '02-brochure_site') {
      const page = poc.contentTypes!.find((type) => type.codeName === 'Northwind.Page') as { expectedItemCount?: number };
      page.expectedItemCount = 2;
      poc.contentTypes!.push({ codeName: 'Northwind.HomePage', displayName: 'Home page', kind: 'page', archetype: 'home', expectedItemCount: 1, pageBuilder: true } as never);
      poc.expected!.contentTypeCodeNames!.push('Northwind.HomePage');
    } else {
      for (const route of poc.routes) route.pageType = 'Northwind.Page';
      poc.routes.forEach((route, index) => { route.variants['en-US'].title = stage02.routes[index].variants['en-US'].title; });
    }
    poc.routes[0].pageType = 'Northwind.HomePage';
    assert.deepEqual(node, poc, stageId);
  }
});

test('P3 runs when the brief supplies no conventions, and its check gates the compile as in the POC', async (t) => {
  const brief = await makeDemoBrief(t, { noConventions: true });
  const result = await compileBrief(brief, { dryRun: true, responsesDir: DEMO_SAMPLES });
  assert.equal(result.record!.phases[0].status, 'sample');
  assert.equal(await readFile(path.join(brief, 'compiled', 'agent-resources', 'design-conventions', 'SKILL.md'), 'utf8'), await readFile(path.join(DEMO_SAMPLES, 'P3-design-conventions.md'), 'utf8'));

  // The POC's own P3 sample describes its Lumen Works fixture: a colour no token of this brief has is a blocker.
  const lumen = path.join(path.dirname(brief), 'lumen-p3');
  await mkdir(lumen, { recursive: true });
  await writeFile(path.join(lumen, 'P3-design-conventions.md'), await readFile(path.join(DEMO_SAMPLES, 'P3-design-conventions.md'), 'utf8').then((text) => text.replace('## Brand\n', '## Brand\n\n- Accent: `#4F46E5` for buttons. [stylesheet:site.css]\n')), 'utf8');
  await assert.rejects(compileBrief(brief, { dryRun: true, responsesDir: lumen }), (e) => e instanceof CompileFailed && /design-conventions skill fails its check/.test(e.message));
});

test('real sessions: answers are cached by prompt, so an unchanged brief is never paid for twice', async (t) => {
  const brief = await makeDemoBrief(t);
  const fake = fakeSessions();
  const first = await compileBrief(brief, { runSession: fake.runSession });
  assert.deepEqual(fake.calls.map((c) => c.label), ['P4', 'P5-03', 'P5-04', 'P5-05', 'P5-06']);
  assert.deepEqual(first.record!.phases.slice(1).map((p) => p.status), ['session', 'session', 'session', 'session', 'session']);
  assert.equal(first.record!.totalCostUsd, 6.25);
  assert.equal(first.record!.dryRun, false);
  // Sessions get no tools and no MCP servers, run outside the brief, and answer into the shim as the POC filed them.
  assert.equal(fake.calls[0].kind, 'json');
  assert.equal(fake.calls[0].destination, path.join(brief, 'compiled', 'shim-run', 'spec', 'responses', 'P4-spec-writer.json'));
  assert.equal(path.relative(brief, fake.calls[0].workingDirectory!).startsWith('..'), true);
  assert.equal(isFile(path.join(brief, 'compiled', 'cache', 'P4.json')), true);
  const firstSpec = await stageSpec(brief, '05-integrations');

  const second = await compileBrief(brief, { runSession: fake.runSession });
  assert.equal(fake.calls.length, 5);
  assert.deepEqual(second.record!.phases.slice(1).map((p) => p.status), ['cached', 'cached', 'cached', 'cached', 'cached']);
  assert.equal(second.record!.totalCostUsd, 0);
  assert.deepEqual(await stageSpec(brief, '05-integrations'), firstSpec);
  assert.equal(await resolveBriefStages(brief), path.join(brief, 'compiled', 'stages'));

  // New owner notes reach every prompt: a new verdict, then the writers run again; a preview only says so.
  await writeFile(path.join(brief, 'scope', 'instructions.md'), '# Custom instructions\n\nKeep the contact page free of a map.\n', 'utf8');
  await assert.rejects(compileBrief(brief, { runSession: fake.runSession }), (e) => e instanceof CompileRefused && /stale/.test(e.message));
  await assert.rejects(resolveBriefStages(brief), /stale/);
  await runReadiness(brief);
  await assert.rejects(resolveBriefStages(brief), /changed since it was compiled/);
  const before = await readFile(path.join(brief, 'compiled', 'COMPILED.json'), 'utf8');
  const preview = await compileBrief(brief, { preview: true, runSession: fake.runSession });
  assert.equal(preview.written, false);
  assert.deepEqual(preview.record!.phases.map((p) => [p.label, p.status]), [['P3', 'supplied'], ['P4', 'would-run']]);
  assert.equal(await readFile(path.join(brief, 'compiled', 'COMPILED.json'), 'utf8'), before);
  assert.equal(fake.calls.length, 5);
  await compileBrief(brief, { runSession: fake.runSession });
  assert.equal(fake.calls.length, 10);
  assert.match(await readFile(path.join(brief, 'compiled', 'shim-run', 'inputs', 'OWNER-NOTES.md'), 'utf8'), /free of a map/);
});

test('a delta answer over the document cap gets one shorten-it turn in the same session (paid sessions only)', async (t) => {
  const brief = await makeDemoBrief(t);
  const long = Array.from({ length: 1300 }, (_, i) => `- integration note ${i + 1}`).join('\n');
  const fake = fakeSessions({ 'P5-05': (answer) => { answer.documents['integrations.md'] = `# Integrations\n\n${long}\n`; } });
  const result = await compileBrief(brief, { runSession: fake.runSession });
  const trim = fake.calls.find((c) => c.label === 'P5-05-trim')!;
  assert.equal(trim.resumeSessionId, 'session-P5-05');
  assert.match(await readFile(trim.promptFile, 'utf8'), /^Assembled, this stage's document set \(.*integrations\.md\) totals \d+ lines; the cap is 1200, so it is \d+ over/);
  assert.deepEqual(result.record!.phases.filter((p) => p.phase === 'P5-trim').map((p) => p.label), ['P5-05-trim']);
  const stage = result.record!.stages.find((s) => s.stageId === '05-integrations')!;
  assert.ok(stage.documentLines <= 1200, `${stage.documentLines} lines`);
  assert.equal(result.record!.ok, true);
});

test('kfb compile and kfb build --brief on a decomposed brief', async (t) => {
  const brief = await makeDemoBrief(t);
  const compiled = await quiet(() => main(['compile', '--brief', brief, '--dry-run', '--responses', DEMO_SAMPLES]));
  assert.equal(compiled.value, 0, compiled.err);
  assert.match(compiled.out, /Compiled\. Next: kfb build --brief .* --dry-run/);

  // A brief compiled from sample answers feeds only a dry-run build.
  await assert.rejects(resolveBriefBuildOptions({ mode: 'build', briefDir: brief } as never), /compiled from sample responses/);
  const options = await resolveBriefBuildOptions({ mode: 'build', briefDir: brief, dryRun: true } as never);
  assert.equal(options.buildResourcesPath, path.join(brief, 'compiled', 'stages'));
  assert.equal(options.projectName, 'Northwind');
  assert.deepEqual(options.languages, []);
  assert.equal(options.secondChannel, 'none');

  const { scope } = await loadBrief(brief);
  assert.equal(scope!.secondChannel.decision, 'none');
  const refused = await quiet(() => main(['compile', '--brief', path.join(path.dirname(brief), 'nope')]));
  assert.equal(refused.value, 2);
});

test('compile refuses a decomposed brief that is not ready, and dry-run flags on a precompiled one', async (t) => {
  const brief = await makeDemoBrief(t);
  const about = path.join(brief, 'content', 'pages', 'about', 'en-US.md');
  await writeFile(about, `${await readFile(about, 'utf8')}
One more line.
`, 'utf8');
  await assert.rejects(compileBrief(brief, { dryRun: true }), (e) => e instanceof CompileRefused && /stale/.test(e.message));
  assert.equal(isFile(path.join(brief, 'compiled', 'COMPILED.json')), false);

  const root = await tempDir(t);
  const precompiled = path.join(root, 'brief');
  await prepareBrief(precompiled, { source: `poc-run:${await makeDemoRun(root, { padAcceptance: true })}` });
  await confirmScope(precompiled, { placeholders: 'accept' });
  await runReadiness(precompiled);
  await assert.rejects(compileBrief(precompiled, { dryRun: true }), (e) => e instanceof CompileRefused && /precompiled brief has no reasoning phase/.test(e.message));
  assert.equal((await compileBrief(precompiled)).mode, 'precompiled');
});
