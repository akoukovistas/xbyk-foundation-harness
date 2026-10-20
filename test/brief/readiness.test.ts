import assert from 'node:assert/strict';
import { readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';

import { confirmScope } from '../../src/brief/confirm.ts';
import { computeBriefHash } from '../../src/brief/load.ts';
import { prepareBrief } from '../../src/brief/prepare-poc-run.ts';
import { findPlaceholders, identicalBodies } from '../../src/brief/readiness/placeholders.ts';
import { currentReadiness, runReadiness } from '../../src/brief/readiness/ready.ts';
import { isVerifiable } from '../../src/brief/readiness/stage-checks.ts';
import type { ReadinessReport } from '../../src/brief/types.ts';
import { MINIMAL_MODEL, makeDemoRun, readJsonFile, tempDir, writeJsonFile } from './helpers.ts';

/** A decomposed demo brief whose only R-07 findings are the demo's own placeholder contact details. */
async function decomposedBrief(t: Parameters<typeof tempDir>[0], options: { model?: boolean; confirm?: boolean } = {}): Promise<string> {
  const root = await tempDir(t);
  const brief = path.join(root, 'brief');
  await prepareBrief(brief, { source: `poc-run:${await makeDemoRun(root, { model: options.model === false ? undefined : MINIMAL_MODEL, tokens: true })}`, mode: 'decompose' });
  if (options.confirm !== false) await confirmScope(brief, { contentRights: 'confirmed' });
  return brief;
}

async function precompiledBrief(t: Parameters<typeof tempDir>[0], runOptions: Parameters<typeof makeDemoRun>[1] = {}): Promise<{ brief: string; run: string }> {
  const root = await tempDir(t);
  const brief = path.join(root, 'brief');
  const run = await makeDemoRun(root, { padAcceptance: true, ...runOptions });
  await prepareBrief(brief, { source: `poc-run:${run}` });
  return { brief, run };
}

const of = (report: ReadinessReport, check: string, severity?: string) =>
  report.findings.filter((f) => f.check === check && (severity === undefined || f.severity === severity));

async function edit(file: string, change: (data: any) => void): Promise<void> {
  const data = await readJsonFile(file);
  change(data);
  await writeJsonFile(file, data);
}

test('a clean decomposed brief: only the demo placeholders block, the report is grouped and bound to the hash', async (t) => {
  const brief = await decomposedBrief(t);
  const { report, mdPath } = await runReadiness(brief);
  assert.deepEqual([...new Set(report.findings.filter((f) => f.severity === 'blocker').map((f) => f.check))], ['R-07']);
  assert.equal(report.verdict, 'not-ready');
  assert.equal(report.briefHash, await computeBriefHash(brief));
  assert.deepEqual(report.checks.filter((c) => c.status === 'skipped').map((c) => c.id), ['R-10', 'R-12']);
  const md = await readFile(mdPath, 'utf8');
  for (const heading of ['## You must decide', '## You should fix', '## FYI', '## Checks']) assert.ok(md.includes(heading), heading);
  assert.match(md, /Verdict: \*\*not-ready\*\*/);
  const manifest = await readJsonFile(path.join(brief, 'brief.json'));
  assert.deepEqual(manifest.readiness, { verdict: 'not-ready', briefHash: report.briefHash, checkedAt: report.checkedAt });
  assert.equal(await computeBriefHash(brief), report.briefHash); // writing the verdict does not stale it
});

test('R-01: schema problems and unreadable JSON block', async (t) => {
  const brief = await decomposedBrief(t);
  await edit(path.join(brief, 'sitemap', 'routes.json'), (d) => { delete d.routes[0]._prov; });
  await writeFile(path.join(brief, 'design', 'archetypes.json'), '{ not json', 'utf8');
  const { report } = await runReadiness(brief);
  const r01 = of(report, 'R-01', 'blocker');
  assert.ok(r01.some((f) => f.where === 'sitemap/routes.json' && /_prov/.test(f.message)));
  assert.ok(r01.some((f) => f.where === 'design/archetypes.json' && /not readable JSON/.test(f.message)));
});

test('R-01 (precompiled): a compiled spec that breaks the stage-spec schema blocks', async (t) => {
  const { brief } = await precompiledBrief(t);
  await edit(path.join(brief, 'compiled', 'stages', '02-brochure_site', 'stage-spec.json'), (d) => { delete d.sourceUrl; });
  const { report } = await runReadiness(brief);
  assert.ok(of(report, 'R-01', 'blocker').some((f) => /sourceUrl/.test(f.message)));
  assert.ok(of(report, 'R-01', 'info').some((f) => /edited after it was imported/.test(f.message)));
});

test('R-02: dangling copy, parent, navigation and asset references', async (t) => {
  const brief = await decomposedBrief(t);
  await rm(path.join(brief, 'content', 'pages', 'about', 'en-US.md'));
  await edit(path.join(brief, 'sitemap', 'routes.json'), (d) => { d.routes[2].parentRouteKey = 'nowhere'; });
  await edit(path.join(brief, 'sitemap', 'navigation.json'), (d) => { d.menus[0].items.push({ label: 'Ghost', routeKey: 'ghost' }); });
  await writeFile(path.join(brief, 'design', 'reference', 'extra.html'), '<img src="../assets/team/missing.png">', 'utf8');
  const messages = of((await runReadiness(brief)).report, 'R-02', 'blocker').map((f) => f.message).join('\n');
  assert.match(messages, /about.*content\/pages\/about\/en-US\.md, which is missing/);
  assert.match(messages, /claims parent "nowhere"/);
  assert.match(messages, /links route "ghost"/);
  assert.match(messages, /extra\.html references assets\/team\/missing\.png/);
});

test('R-03: duplicate keys, undescribed archetypes, unconfirmed cultures and exemplar strings', async (t) => {
  const brief = await decomposedBrief(t);
  await edit(path.join(brief, 'sitemap', 'routes.json'), (d) => {
    d.routes.push({ ...d.routes[1], variants: { 'en-US': { ...d.routes[1].variants['en-US'], path: '/about-2' } } });
    d.routes[2].archetype = 'gallery';
    d.routes[0].variants['de-DE'] = { path: '/de', title: 'Startseite' };
    d.routes[0].variants['en-US'].title = 'Meet the Aurora EV';
  });
  const { report } = await runReadiness(brief);
  const blockers = of(report, 'R-03', 'blocker').map((f) => f.message).join('\n');
  assert.match(blockers, /routeKey "about" appears more than once/);
  assert.match(blockers, /archetype "gallery", which design\/archetypes.json does not describe/);
  assert.match(blockers, /exemplar's "Aurora EV"/);
  assert.ok(of(report, 'R-03', 'warning').some((f) => /de-DE variant/.test(f.message)));
});

test('R-03 (precompiled): the compiled specs must describe the brief\'s project', async (t) => {
  const { brief } = await precompiledBrief(t);
  await edit(path.join(brief, 'brief.json'), (d) => { d.project.prefix = 'Southwind'; });
  assert.ok(of((await runReadiness(brief)).report, 'R-03', 'blocker').some((f) => /prefix is 'Northwind' but the brief's project prefix is 'Southwind'/.test(f.message)));
});

test('R-04: a brief without a content model blocks', async (t) => {
  const brief = await decomposedBrief(t, { model: false });
  assert.match(of((await runReadiness(brief)).report, 'R-04', 'blocker')[0].message, /no content model/);
});

test('R-05: an archetype without a reference and tokens below the minimums block; a generated reference is noted', async (t) => {
  const brief = await decomposedBrief(t);
  await edit(path.join(brief, 'design', 'archetypes.json'), (d) => { d.archetypes[1].status = 'missing'; delete d.archetypes[1].reference; d.archetypes[0].status = 'generated'; });
  await edit(path.join(brief, 'design', 'tokens.json'), (d) => { d.palette = d.palette.slice(0, 3); d.fontFamilies = []; delete d.layout.container; });
  const { report } = await runReadiness(brief);
  const messages = of(report, 'R-05', 'blocker').map((f) => f.message).join('\n');
  assert.match(messages, /archetype "inner" has no design reference/);
  assert.match(messages, /3 colour\(s\); at least 8/);
  assert.match(messages, /no font family/);
  assert.match(messages, /no container width/);
  assert.ok(of(report, 'R-05', 'info').some((f) => /generated reference/.test(f.message)));
});

test('R-05 (precompiled): missing tokens are a warning, as in the POC preflight', async (t) => {
  const { brief } = await precompiledBrief(t);
  assert.ok(of((await runReadiness(brief)).report, 'R-05', 'warning').some((f) => /DESIGN-TOKENS\.json/.test(f.message)));
});

test('R-06: a page without copy blocks; copy bound to no route is noted', async (t) => {
  const brief = await decomposedBrief(t);
  await edit(path.join(brief, 'sitemap', 'routes.json'), (d) => { delete d.routes[1].variants['en-US'].content; });
  const { report } = await runReadiness(brief);
  assert.match(of(report, 'R-06', 'blocker')[0].message, /route "about" has no copy in en-US/);
  assert.ok(of(report, 'R-06', 'info').some((f) => /content\/pages\/about\/en-US.md is not bound/.test(f.message)));
});

test('R-07: every placeholder shape is caught and real copy is not', () => {
  const kinds = (text: string) => findPlaceholders(text).map((h) => h.kind);
  assert.deepEqual(kinds('Lorem ipsum dolor sit amet'), ['lorem ipsum']);
  assert.deepEqual(kinds('Heading goes here'), ['design-tool default text']);
  assert.deepEqual(kinds('Add your title here'), ['design-tool default text']);
  assert.deepEqual(kinds('Our opening hours are [TBD].'), ['[TBD] marker']);
  assert.deepEqual(kinds('Write to jane@example.com'), ['example address']);
  assert.deepEqual(kinds('Write to shop@northwind.example'), ['example address']);
  assert.deepEqual(kinds('Call (212) 555-7890'), ['555 phone number']);
  assert.deepEqual(kinds('Telephone: +44 1422 555 0148'), ['555 phone number']);
  for (const real of ['## Heading\n\nWe build steel touring frames.', 'Call +420 555 123 456', 'Write to info@koukovistas.com', 'TBDs are tracked internally in lowercase: tbd']) {
    assert.deepEqual(findPlaceholders(real), [], real);
  }
  const body = 'We make three things: touring frames, randonneur frames, and the racks and bags that go on them.';
  assert.deepEqual(identicalBodies([
    { where: 'a.md', group: 'a', body: `# A\n\n> Source: one\n\n${body}` },
    { where: 'b.md', group: 'b', body: `# B\nSource: two\n${body}` },
    { where: 'c.md', group: 'c', body: 'Different copy entirely, long enough to count as a page body of its own here.' },
  ]), [['a.md', 'b.md']]);
});

test('R-07: placeholders block until the owner accepts them, then they warn', async (t) => {
  const brief = await decomposedBrief(t);
  await writeFile(path.join(brief, 'content', 'pages', 'home', 'en-US.md'), (await readFile(path.join(brief, 'content', 'pages', 'home', 'en-US.md'), 'utf8')) + '\nLorem ipsum dolor sit amet.\n', 'utf8');
  const first = (await runReadiness(brief)).report;
  assert.ok(of(first, 'R-07', 'blocker').some((f) => /lorem ipsum/.test(f.message) && f.where === 'content/pages/home/en-US.md'));
  assert.match(of(first, 'R-07', 'blocker')[0].answer!, /--placeholders accept/);
  await confirmScope(brief, { placeholders: 'accept' });
  const second = (await runReadiness(brief)).report;
  assert.equal(of(second, 'R-07', 'blocker').length, 0);
  assert.ok(of(second, 'R-07', 'warning').length >= 3);
  assert.equal(second.verdict, 'ready-with-warnings');
});

test('R-08: unconfirmed scope is the owner\'s decision; a hand-edited confirmation blocks', async (t) => {
  const brief = await decomposedBrief(t, { confirm: false });
  await edit(path.join(brief, 'scope', 'scope.json'), (d) => {
    d.languages = { decision: 'unconfirmed', requested: [], detected: ['cs-CZ'] };
    d.secondChannel = { decision: 'unconfirmed', candidates: ['https://shop.example.org'] };
  });
  const decide = of((await runReadiness(brief)).report, 'R-08').filter((f) => f.group === 'decide');
  assert.deepEqual(decide.map((f) => f.message.split(':')[0]), ['Languages', 'Second channel (stage 04)', 'Content rights']);
  assert.match(decide[0].message, /cs-CZ/);
  assert.match(decide[0].answer!, /kfb confirm --brief ".*" --languages/);
  assert.match(decide[1].message, /shop\.example\.org/);
  await edit(path.join(brief, 'scope', 'scope.json'), (d) => {
    d.languages = { decision: 'none-detected', requested: [] };
    d.secondChannel = { decision: 'none', decidedBy: 'nothing-detected' };
    d.contentRights = { decision: 'confirmed' };
  });
  const report = (await runReadiness(brief)).report;
  assert.equal(of(report, 'R-08').filter((f) => f.group === 'decide').length, 0);
  assert.match(of(report, 'R-08', 'blocker')[0].message, /contentRights is confirmed, but confirmations\[\] has no record/);
});

test('R-09: more than eight archetypes and an oversized document set warn', async (t) => {
  const brief = await decomposedBrief(t);
  await edit(path.join(brief, 'sitemap', 'routes.json'), (d) => {
    for (let n = 0; n < 8; n++) d.routes.push({ ...d.routes[1], routeKey: `x${n}`, pageKey: `x${n}`, archetype: `kind${n}`, variants: { 'en-US': { ...d.routes[1].variants['en-US'], path: `/x${n}` } } });
  });
  await edit(path.join(brief, 'design', 'archetypes.json'), (d) => {
    for (let n = 0; n < 8; n++) d.archetypes.push({ ...d.archetypes[1], id: `kind${n}`, routeKeys: [`x${n}`] });
  });
  await writeFile(path.join(brief, 'content-model', 'docs', 'huge.md'), 'line\n'.repeat(1300), 'utf8');
  const warnings = of((await runReadiness(brief)).report, 'R-09', 'warning').map((f) => f.message).join('\n');
  assert.match(warnings, /10 archetypes/);
  assert.match(warnings, /total \d+ lines/);
});

test('R-11: an unresolved conflict is a decision; a resolved one is noted', async (t) => {
  const brief = await decomposedBrief(t);
  await writeJsonFile(path.join(brief, 'readiness', 'CONFLICTS.json'), {
    schemaVersion: 1,
    conflicts: [
      { id: 'C-01', topic: 'brand name', options: ['Northwind Bikes', 'Northwind Cycles'], resolved: false },
      { id: 'C-02', topic: 'primary colour', resolved: true, resolution: 'the CSS wins' },
    ],
  });
  const report = (await runReadiness(brief)).report;
  assert.match(of(report, 'R-11').find((f) => f.group === 'decide')!.message, /C-01: brand name\. Options: Northwind Bikes \| Northwind Cycles/);
  assert.ok(of(report, 'R-11', 'info').some((f) => /C-02/.test(f.message)));
});

test('precompiled: a disabled stage cannot block, and every finding names its stage', async (t) => {
  const { brief } = await precompiledBrief(t, { disabledStage: true });
  await confirmScope(brief, { contentRights: 'confirmed', placeholders: 'accept' });
  const { report } = await runReadiness(brief);
  assert.equal(report.counts.blockers, 0);
  assert.ok(report.findings.some((f) => f.where === 'compiled/stages/03-localization' && f.severity === 'warning' && /\(stage disabled\)/.test(f.message)));
  assert.ok(report.findings.some((f) => f.check === 'R-03' && /stage disabled: no extra language was confirmed/.test(f.message)));
});

test('a verdict is current only for the exact brief it was made for', async (t) => {
  const { brief } = await precompiledBrief(t);
  assert.match((await currentReadiness(brief)).reason!, /no readiness verdict yet/);
  await runReadiness(brief);
  assert.match((await currentReadiness(brief)).reason!, /is not-ready/);
  await confirmScope(brief, { contentRights: 'confirmed', placeholders: 'accept' });
  assert.match((await currentReadiness(brief)).reason!, /stale/);
  await runReadiness(brief);
  assert.deepEqual(await currentReadiness(brief), { ok: true, verdict: 'ready-with-warnings' });
  await writeFile(path.join(brief, 'compiled', 'stages', '02-brochure_site', 'build_resources', 'content_source', 'home.md'), 'changed', 'utf8');
  assert.match((await currentReadiness(brief)).reason!, /stale/);
});

test('the ported acceptance verifiability rule matches the POC', () => {
  assert.equal(isVerifiable({ gate: 'smoke', text: 'Every route answers 200.' }), true);
  assert.equal(isVerifiable({ gate: 'smoke', text: 'The site works well.' }), false);
  assert.equal(isVerifiable({ gate: 'judge', text: 'short' }), false);
});
