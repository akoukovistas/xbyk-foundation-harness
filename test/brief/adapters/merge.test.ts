import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';

import { prepareBrief, parseSource } from '../../../src/brief/adapters/index.ts';
import { trustOf } from '../../../src/brief/adapters/merge.ts';
import { BriefError, isFile, loadBrief } from '../../../src/brief/load.ts';
import { runReadiness } from '../../../src/brief/readiness/ready.ts';
import { main } from '../../../src/cli/main.ts';
import { MINIMAL_MODEL, makeDemoRun, quiet, readJsonFile, tempDir, writeJsonFile } from '../helpers.ts';
import { crawlProject, writeText, prepareCrawl } from './helpers.ts';

type Conflict = { id: string; topic: string; where?: string; options?: string[]; resolved: boolean; resolution?: string };

test('the dispatcher: <kind>:<path>, known kinds only, --mode for poc-run only', async (t) => {
  assert.deepEqual(parseSource('staged:C:\\work\\demo'), { kind: 'staged', location: 'C:\\work\\demo' });
  assert.throws(() => parseSource('C:\\work\\demo'), BriefError);
  const root = await tempDir(t);
  await assert.rejects(prepareBrief(path.join(root, 'b'), { source: 'figma:abc' }), /unknown source kind 'figma'; available: poc-run, content-model, markdown, crawl, ingest, staged /);
  await assert.rejects(prepareBrief(path.join(root, 'b'), { source: 'markdown:x', mode: 'decompose' }), /--mode applies to poc-run sources only/);
  assert.equal(trustOf({ source: 'human', method: 'human', confidence: 'low' }), 4);
  assert.ok(trustOf({ source: 'a', method: 'deterministic', confidence: 'high' }) > trustOf({ source: 'a', method: 'agentic', confidence: 'medium' }));
});

test('a crawl then markdown: provenance decides each disagreement, a tie stays open, nothing is settled silently', async (t) => {
  const { root, project } = await crawlProject(t);
  const brief = path.join(root, 'brief');
  await prepareCrawl(brief, project);
  const notes = path.join(root, 'pages');
  // Everything stated (high confidence): a different title and a different text for /about/, plus a new page.
  await writeText(path.join(notes, 'about.md'), '---\nrouteKey: about\npath: /about/\narchetype: inner\ntitle: About Northwind\n---\n# About Northwind\n\nRewritten by the owner.\n');
  await writeText(path.join(notes, 'careers.md'), '---\nrouteKey: careers\npath: /careers/\narchetype: inner\ntitle: Careers\nnavOrder: 9\n---\n# Careers\n\nWe are hiring a researcher.\n');
  const result = await prepareBrief(brief, { source: `markdown:${notes}` });
  assert.deepEqual(result.conflicts, { added: 2, unresolved: 1 });

  const conflicts = (await readJsonFile(path.join(brief, 'readiness', 'CONFLICTS.json'))).conflicts as Conflict[];
  const title = conflicts.find((c) => /title/.test(c.topic))!;
  // the route title: markdown's front matter (high) beats the crawl's derived route (medium)
  assert.equal(title.resolved, true);
  assert.match(title.resolution!, /kept "About Northwind" from markdown \(deterministic, high\)/);
  const copy = conflicts.find((c) => /copy of about/.test(c.topic))!;
  // the copy: verbatim <main> text (high) against the owner's file (high) - a tie the owner settles
  assert.equal(copy.resolved, false);
  assert.match(copy.where!, /sources\/markdown\/alternates\/content\/pages\/about\/en-US\.md/);
  assert.match(await readFile(path.join(brief, 'content', 'pages', 'about', 'en-US.md'), 'utf8'), /founded in 2019/);
  assert.match(await readFile(path.join(brief, 'sources', 'markdown', 'alternates', 'content', 'pages', 'about', 'en-US.md'), 'utf8'), /Rewritten by the owner/);

  const { routes, navigation, archetypes, manifest } = await loadBrief(brief);
  assert.equal(routes!.routes.find((r) => r.routeKey === 'about')!.variants['en-US'].title, 'About Northwind');
  assert.ok(routes!.routes.some((r) => r.routeKey === 'careers'));
  // the crawl's archetype stays captured; markdown's "missing" placeholder for the same id never downgrades it
  assert.equal(archetypes!.archetypes.find((a) => a.id === 'inner')!.status, 'captured-unverified');
  // markdown's own main menu (careers only) adds its item to the crawl's menu; the crawl's order stands
  assert.deepEqual(navigation!.menus.find((m) => m.id === 'main')!.items.map((i) => i.label), ['About', 'Services', 'Journal', 'Contact', 'Careers']);
  assert.deepEqual(manifest.sources.map((s) => s.id), ['crawl', 'markdown']);

  const { report } = await runReadiness(brief);
  const decide = report.findings.filter((f) => f.group === 'decide');
  assert.ok(decide.some((f) => f.check === 'R-11' && /copy of about/.test(f.message)));
  assert.ok(report.findings.some((f) => f.check === 'R-11' && f.severity === 'info' && /resolved/.test(f.message)));
});

test('a supplied model JSON (high) replaces the model parsed from a crawl Markdown model (medium), recorded as resolved', async (t) => {
  const { root, project } = await crawlProject(t);
  const brief = path.join(root, 'brief');
  await prepareCrawl(brief, project);
  const file = path.join(root, 'model.json');
  await writeJsonFile(file, MINIMAL_MODEL);
  const result = await prepareBrief(brief, { source: `content-model:${file}` });
  assert.deepEqual(result.conflicts, { added: 1, unresolved: 0 });
  assert.deepEqual(await readJsonFile(path.join(brief, 'content-model', 'model.json')), MINIMAL_MODEL);
  const { manifest } = await loadBrief(brief);
  assert.equal(manifest.sections.contentModel._prov!.source, 'content-model');
  const conflict = (await readJsonFile(path.join(brief, 'readiness', 'CONFLICTS.json'))).conflicts[0] as Conflict;
  assert.match(conflict.resolution!, /kept the content-model model from content-model \(deterministic, high\)/);
});

test('a crawl re-run into the same folder replaces the earlier import: no conflicts with itself, the new copy wins', async (t) => {
  const { root, project } = await crawlProject(t);
  const brief = path.join(root, 'brief');
  await prepareCrawl(brief, project);
  const old = 'Northwind Studio was founded in 2019';
  for (const name of ['page.html', 'rendered.html']) {
    const file = path.join(project, 'crawl', 'archive', 'pages', 'about~slash', name);
    await writeText(file, (await readFile(file, 'utf8')).replace(old, 'Northwind Studio was founded in 2018'));
  }
  const again = await prepareCrawl(brief, project);
  assert.equal(again.sourceId, 'crawl');
  assert.deepEqual(again.conflicts, { added: 0, unresolved: 0 });
  const { pages } = await loadBrief(brief);
  const about = JSON.stringify(pages);
  assert.match(about, /founded in 2018/);
  assert.doesNotMatch(about, /founded in 2019/);
});

test('the same source twice adds nothing to decide; markdown first then the crawl upgrades missing archetypes', async (t) => {
  const { root, project } = await crawlProject(t);
  const brief = path.join(root, 'brief');
  await prepareCrawl(brief, project);
  const again = await prepareCrawl(brief, project);
  // The same folder again replaces its earlier import under the same id.
  assert.equal(again.sourceId, 'crawl');
  assert.deepEqual(again.conflicts, { added: 0, unresolved: 0 });
  assert.equal(isFile(path.join(brief, 'readiness', 'CONFLICTS.json')), false);
  assert.deepEqual((await readJsonFile(path.join(brief, 'sources', 'SOURCES.json'))).sources.map((s: { id: string }) => s.id), ['crawl']);

  const other = path.join(root, 'other');
  const notes = path.join(root, 'pages');
  await writeText(path.join(notes, 'home.md'), '---\npath: /\narchetype: home\ntitle: Home\n---\n# Home\n\nOwner copy.\n');
  await prepareBrief(other, { source: `markdown:${notes}`, brand: 'Northwind Studio', prefix: 'Northwind' });
  assert.equal((await loadBrief(other)).archetypes!.archetypes[0].status, 'missing');
  await prepareCrawl(other, project);
  const { archetypes, routes } = await loadBrief(other);
  assert.deepEqual(archetypes!.archetypes.find((a) => a.id === 'home'), {
    id: 'home', status: 'captured-unverified', reference: 'home.html', locale: 'en-US', routeKeys: ['home'], fidelityScore: null,
    _prov: { source: 'crawl', ref: 'archive (home)', method: 'deterministic', confidence: 'medium', note: 'the crawl\'s rendered DOM with its captured CSS; not yet checked to render offline like the original' },
  });
  const home = routes!.routes.find((r) => r.routeKey === 'home')!;
  assert.equal(home.variants['en-US'].design, 'home.html'); // filled in, not a conflict
  assert.equal(home.variants['en-US'].content, 'home/en-US.md');
});

test('kfb prepare takes several --source options and applies them in order', async (t) => {
  const root = await tempDir(t);
  const brief = path.join(root, 'brief');
  const pages = path.join(root, 'pages');
  await writeText(path.join(pages, 'home.md'), '---\nrouteKey: home\npath: /\ntitle: Home\n---\n# Welcome\n');
  const file = path.join(root, 'model.json');
  await writeJsonFile(file, MINIMAL_MODEL);
  const run = await quiet(() => main(['prepare', '--brief', brief, '--brand', 'Northwind', '--prefix', 'Northwind', '--source', `markdown:${pages}`, '--source', `content-model:${file}`]));
  assert.equal(run.value, 0, run.err);
  assert.match(run.out, /Prepared .* from markdown:.* as source 'markdown'; the brief was created\.[\s\S]*Prepared .* from content-model:.* as source 'content-model'\.\n[\s\S]*Next: kfb ready/);
  const help = (await quiet(() => main(['prepare', '--help']))).out;
  assert.match(help, /staged\s+a folder an agent wrote/);
  assert.match(help, /crawl\s+a crawl of an existing site in the documented format/);
  assert.doesNotMatch(help, /sales/i);
  assert.equal((await quiet(() => main(['prepare', '--brief', brief, '--source', 'notes:x']))).value, 2);
});

test('a precompiled POC brief takes no other source; a POC run is imported first and alone', async (t) => {
  const root = await tempDir(t);
  const brief = path.join(root, 'brief');
  await prepareBrief(brief, { source: `poc-run:${await makeDemoRun(root)}` });
  const file = path.join(root, 'model.json');
  await writeJsonFile(file, MINIMAL_MODEL);
  await assert.rejects(prepareBrief(brief, { source: `content-model:${file}` }), /precompiled POC stage specs/);
  const { project } = await crawlProject(t);
  const second = path.join(root, 'second');
  await prepareCrawl(second, project);
  await assert.rejects(prepareBrief(second, { source: `poc-run:${path.join(root, 'run')}` }), /already has sources/);
});
