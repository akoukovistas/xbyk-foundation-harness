import assert from 'node:assert/strict';
import { readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';

import { prepareBrief } from '../../../src/brief/adapters/index.ts';
import { locateCrawl } from '../../../src/brief/adapters/crawl.ts';
import { confirmScope } from '../../../src/brief/confirm.ts';
import { initBrief } from '../../../src/brief/init.ts';
import { BriefError, isFile, listFilesRecursive, loadBrief } from '../../../src/brief/load.ts';
import { runReadiness } from '../../../src/brief/readiness/ready.ts';
import { readJsonFile, tempDir } from '../helpers.ts';
import { CRAWL_FIXTURE, SECRET_MARKER, crawlProject, prepareCrawl } from './helpers.ts';

test('a folder holding crawl/, the crawl folder itself, or neither', async (t) => {
  const located = await locateCrawl(CRAWL_FIXTURE);
  assert.equal(located.crawlDir, path.join(CRAWL_FIXTURE, 'crawl'));
  assert.equal(located.modelFile, path.join(CRAWL_FIXTURE, 'content-model.md'));
  const direct = await locateCrawl(path.join(CRAWL_FIXTURE, 'crawl'));
  assert.equal(direct.projectDir, undefined);
  assert.equal(direct.modelFile, path.join(CRAWL_FIXTURE, 'content-model.md'));
  const root = await tempDir(t);
  await assert.rejects(locateCrawl(root), /holds no crawl/);
  await assert.rejects(prepareBrief(path.join(root, 'b'), { source: `crawl:${path.join(root, 'nope')}` }), /crawl folder not found/);
});

test('links between captured pages may name rendered.html or the page folder, not only page.html', async (t) => {
  const { root, project } = await crawlProject(t);
  const archive = path.join(project, 'crawl', 'archive');
  for (const relative of (await listFilesRecursive(archive)).filter((f) => f.endsWith('.html'))) {
    const file = path.join(archive, ...relative.split('/'));
    const html = await readFile(file, 'utf8');
    // About through its folder, everything else through rendered.html.
    await writeFile(file, html.replace(/href="([^"]*about~slash\/)page\.html/g, 'href="$1').replace(/href="([^"]*)page\.html/g, 'href="$1rendered.html'), 'utf8');
  }
  const brief = path.join(root, 'brief');
  await prepareCrawl(brief, project);
  const [main] = (await loadBrief(brief)).navigation!.menus;
  assert.deepEqual(main.items.map((i) => [i.label, i.routeKey ?? i.href]), [
    ['About', 'about'], ['Services', 'services'], ['Journal', 'https://www.northwind-studio.example/journal/'], ['Contact', 'contact'],
  ]);
});

test('a crawl and its Markdown model map into a schema-valid brief and never copies a secret', async (t) => {
  const { root, project } = await crawlProject(t);
  const brief = path.join(root, 'brief');
  const result = await prepareCrawl(brief, project);
  assert.equal(result.sourceId, 'crawl');
  assert.equal(result.created, true);
  assert.deepEqual(result.followUps, []);
  assert.equal(result.counts.skipped, 1); // the planted crawl/assets/license.txt; the project-root secrets are never even listed

  const loaded = await loadBrief(brief);
  assert.deepEqual(loaded.problems, []);
  assert.deepEqual(loaded.manifest.project, { brand: 'Northwind Studio', prefix: 'Northwind', slug: 'northwind-studio', sourceUrl: 'https://www.northwind-studio.example/', primaryLanguage: 'en-US' });
  assert.deepEqual(loaded.manifest.sources, [{ id: 'crawl', kind: 'crawl' }]);
  for (const section of ['sitemap', 'design', 'content', 'contentModel']) assert.equal(loaded.manifest.sections[section].status, 'present', section);

  // sitemap: captured pages in URL order, the uncaptured /journal/ as a container
  const routes = loaded.routes!.routes;
  assert.deepEqual(routes.map((r) => [r.routeKey, r.archetype, r.parentRouteKey, r.navOrder, r.container]), [
    ['home', 'home', null, null, false],
    ['about', 'inner', null, 1, false],
    ['contact', 'inner', null, 4, false],
    ['journal/opening-the-studio', 'inner', 'journal', null, false],
    ['services', 'listing', null, 2, false],
    ['services/consulting', 'detail', 'services', 1, false],
    ['services/training', 'detail', 'services', 2, false],
    ['journal', 'container', null, null, true],
  ]);
  const about = routes.find((r) => r.routeKey === 'about')!;
  assert.deepEqual(about.variants['en-US'], { path: '/about/', title: 'About us', slug: 'about', sourceUrl: 'https://www.northwind-studio.example/about/', design: 'about.html', content: 'about/en-US.md' });
  assert.equal(about.pageType, 'Northwind.ContentPage'); // from the model's Example URLs
  assert.equal(about._prov.confidence, 'medium');

  // navigation: visible header links in layout.json order, the submenu from the DOM, no logo, uncaptured links absolute
  const [main, footer] = loaded.navigation!.menus;
  assert.deepEqual(main.items, [
    { label: 'About', routeKey: 'about' },
    { label: 'Services', routeKey: 'services', children: [{ label: 'Design consulting', routeKey: 'services/consulting' }, { label: 'Team training', routeKey: 'services/training' }] },
    { label: 'Journal', href: 'https://www.northwind-studio.example/journal/' },
    { label: 'Contact', routeKey: 'contact' },
  ]);
  assert.deepEqual(footer.items.map((i) => i.label), ['Privacy', 'LinkedIn']);

  // content: verbatim main region, hidden / consent / script text left out, a page without <main> at medium confidence
  const home = loaded.pages.find((p) => p.pageKey === 'home')!;
  assert.match(home.body, /^# Home\n\n> Source: https:\/\/www\.northwind-studio\.example\/\n/);
  assert.match(home.body, /# Design that ships\n\nWe help product teams turn research into interfaces people enjoy using\. {2}\nBased in Brno, working worldwide\./);
  assert.match(home.body, /!\[The Northwind team at work\]\(\.\.\/\.\.\/\.\.\/design\/assets\/team--665544332211\.png\)/);
  for (const absent of ['Swipe to see more', 'We use cookies', 'Privacy', 'Contact\n']) assert.ok(!home.body.includes(absent), absent);
  assert.equal(home.frontMatter!._prov.confidence, 'high');
  const contact = loaded.pages.find((p) => p.pageKey === 'contact')!;
  assert.equal(contact.frontMatter!._prov.confidence, 'medium');
  assert.match(contact.body, /Ukázková 12, 602 00 Brno/);
  assert.ok(!contact.body.includes('Journal'), 'the header is not copy');

  // design: rendered DOM with local references re-pointed, CSS under reference/css, assets with a manifest
  const reference = await readFile(path.join(brief, 'design', 'reference', 'services--training.html'), 'utf8');
  assert.match(reference, /href="css\/site--a1b2c3d4e5f6\.css"/);
  assert.match(reference, /src="\.\.\/assets\/logo--5d4c3b2a1f0e\.svg"/);
  assert.match(reference, /href="services--consulting\.html"/);
  assert.match(reference, /href="https:\/\/www\.northwind-studio\.example\/privacy\/"/);
  assert.ok(!/archive\/|\.\.\/\.\.\/\.\.\/assets/.test(reference), 'no crawl-relative path is left');
  const css = await readFile(path.join(brief, 'design', 'reference', 'css', 'site--a1b2c3d4e5f6.css'), 'utf8');
  assert.match(css, /url\("\.\.\/\.\.\/assets\/northwind-sans--0a1b2c3d4e5f\.woff2"\)/);
  assert.match(await readFile(path.join(brief, 'design', 'reference', 'css', 'inline-styles.css'), 'utf8'), /url\("\.\.\/\.\.\/assets\/logo--5d4c3b2a1f0e\.svg"\)/);
  assert.deepEqual(loaded.assetManifest!.assets.map((a) => [a.file, a.kind]), [
    ['hero--112233445566.png', 'image'], ['logo--5d4c3b2a1f0e.svg', 'image'], ['northwind-sans--0a1b2c3d4e5f.woff2', 'font'], ['team--665544332211.png', 'image'],
  ]);
  assert.deepEqual((loaded.assetManifest!.dropped as { file: string }[]).map((d) => d.file), ['app--abcdefabcdef.js', 'asset--0f0f0f0f0f0f.bin', 'data--fedcbafedcba.json']);
  assert.ok(isFile(path.join(brief, 'design', 'reference', 'captures', 'home.png')));
  assert.ok(isFile(path.join(brief, 'design', 'reference', 'captures', 'home.interactions.json')));
  assert.deepEqual(loaded.archetypes!.archetypes.map((a) => [a.id, a.status, a.reference]), [
    ['home', 'captured-unverified', 'home.html'], ['inner', 'captured-unverified', 'about.html'], ['listing', 'captured-unverified', 'services.html'], ['detail', 'captured-unverified', 'services--consulting.html'],
  ]);
  assert.equal(loaded.tokens!.layout!.container!.px, 1200);
  assert.equal(loaded.tokens!._prov.confidence, 'medium');

  // model: parsed faithfully, the document kept for the builders
  assert.equal((loaded.model as { contentTypes: unknown[] }).contentTypes.length, 8);
  assert.equal(loaded.manifest.sections.contentModel._prov!.confidence, 'medium');
  assert.ok(isFile(path.join(brief, 'content-model', 'docs', 'content-model.md')));

  // scope: the cs-CZ alternate was detected, so the owner decides
  assert.deepEqual(loaded.scope!.languages, { decision: 'unconfirmed', requested: [], detected: ['cs-CZ'], unrequested: ['cs-CZ'] });

  // secrets: nothing from appsettings, .xbyk, backups or licence files anywhere in the brief
  for (const file of await listFilesRecursive(brief)) {
    assert.ok(!/appsettings|\.xbyk|bacpac|DeploymentPackage|license\.txt/i.test(file), file);
    if (/\.(json|md|html|css|txt)$/.test(file)) assert.ok(!(await readFile(path.join(brief, ...file.split('/')), 'utf8')).includes(SECRET_MARKER), file);
  }
  const sources = await readJsonFile(path.join(brief, 'sources', 'SOURCES.json'));
  assert.equal(sources.sources[0].skipped, 1);
  assert.ok(Object.keys(sources.sources[0].files).every((f: string) => !/appsettings|\.xbyk/.test(f)));
});

test('kfb ready on a crawled brief: only the detected language is left to decide, then it is ready', async (t) => {
  const { root, project } = await crawlProject(t);
  const brief = path.join(root, 'brief');
  await prepareCrawl(brief, project);
  const first = (await runReadiness(brief)).report;
  assert.equal(first.verdict, 'not-ready');
  assert.deepEqual(first.findings.filter((f) => f.severity !== 'info').map((f) => [f.check, f.group]), [['R-08', 'decide']]);
  assert.match(first.findings[0].message, /also serves cs-CZ/);
  assert.equal(first.findings.filter((f) => f.check === 'R-05' && /captured page/.test(f.message)).length, 4);

  await confirmScope(brief, { languages: ['none'] });
  const second = (await runReadiness(brief)).report;
  assert.equal(second.verdict, 'ready');
  assert.deepEqual(second.checks.filter((c) => c.status === 'failed'), []);
});

test('an unfaithful Markdown model is kept as evidence and readiness asks for the model step', async (t) => {
  const { root, project } = await crawlProject(t);
  const modelFile = path.join(project, 'content-model.md');
  await writeFile(modelFile, (await readFile(modelFile, 'utf8')).replace('(`Northwind.Image`, max 1) | no | Landscape', '(`Northwind.Image`) | no | Landscape'), 'utf8');
  const brief = path.join(root, 'brief');
  const result = await prepareCrawl(brief, project);
  assert.equal(result.followUps.length, 1);
  assert.equal(result.followUps[0].step, 'model');
  assert.match(result.followUps[0].reason, /ServiceImage: the selector states no maximum/);
  assert.ok(!isFile(path.join(brief, 'content-model', 'model.json')));
  assert.ok(isFile(path.join(brief, 'content-model', 'docs', 'content-model.md')));
  const draft = await readJsonFile(path.join(brief, 'sources', 'crawl', 'content-model.draft.json'));
  // The parser's own finding, and the ported validator's rule for the same field.
  assert.equal(draft.problems.length, 2);
  assert.match(draft.problems[1], /^validator: selector-limits at contentTypes\[1\]\.fields\[2\]/);
  assert.equal(draft.model.contentTypes.length, 8);
  const { manifest } = await loadBrief(brief);
  assert.equal(manifest.sections.contentModel.status, 'missing');
  assert.match(manifest.sections.contentModel._prov!.note!, /needs the model step/);

  const { report } = await runReadiness(brief);
  const r04 = report.findings.filter((f) => f.check === 'R-04');
  assert.equal(r04.length, 1, 'one blocker, not the generic "no model" as well');
  assert.equal(r04[0].severity, 'blocker');
  assert.match(r04[0].message, /source crawl: the Markdown content model could not be mapped faithfully/);
  assert.match(r04[0].answer!, /kfb model/);
});

test('a project without content-model.md: the crawl still maps, readiness asks for the model step', async (t) => {
  const { root, project } = await crawlProject(t);
  await rm(path.join(project, 'content-model.md'));
  const brief = path.join(root, 'brief');
  const result = await prepareCrawl(brief, project);
  assert.match(result.warnings.join('\n'), /no content-model\.md found/);
  const { report } = await runReadiness(brief);
  assert.ok(report.findings.some((f) => f.check === 'R-04' && /has no content-model\.md beside it/.test(f.message)));
  assert.ok(report.findings.some((f) => f.check === 'R-04' && /no content-model documents/.test(f.message) && f.severity === 'warning'));
});

test('a crawl fills a brief kfb init made: the brief\'s identity wins, a disagreement is a conflict', async (t) => {
  const { root, project } = await crawlProject(t);
  const brief = path.join(root, 'brief');
  await initBrief(brief, { brand: 'Northwind Design', prefix: 'Northwind', primaryLanguage: 'en-GB' });
  const result = await prepareCrawl(brief, project);
  assert.equal(result.created, false);
  assert.match(result.warnings.join('\n'), /the brief's primary language is en-GB|1 unresolved conflict/);
  const { manifest, routes, pages } = await loadBrief(brief);
  assert.equal(manifest.project.brand, 'Northwind Design');
  assert.equal(manifest.project.primaryLanguage, 'en-GB');
  assert.equal(manifest.project.sourceUrl, 'https://www.northwind-studio.example/');
  assert.ok(routes!.routes.every((r) => Object.keys(r.variants).join() === 'en-GB'));
  assert.ok(pages.every((p) => p.culture === 'en-GB'));
  const conflicts = await readJsonFile(path.join(brief, 'readiness', 'CONFLICTS.json'));
  assert.deepEqual(conflicts.conflicts.map((c: { topic: string; resolved: boolean }) => [c.topic, c.resolved]), [["project brand: the brief says 'Northwind Design', the crawl source says 'Northwind Studio'", false]]);
  // --brand / --prefix override what the source suggests when the brief is created by prepare
  const other = path.join(root, 'other');
  await prepareCrawl(other, project, { brand: 'NW', prefix: 'Nw' });
  assert.deepEqual((await loadBrief(other)).manifest.project.prefix, 'Nw');
});
