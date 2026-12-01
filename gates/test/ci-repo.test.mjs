import assert from 'node:assert/strict';
import path from 'node:path';
import { rm } from 'node:fs/promises';
import { test } from 'node:test';

import { runGate } from '../lib/gate.mjs';
import { checks, GATE } from '../ci-repo.mjs';
import { workspace, spec, writeSpec, argv, ci, edit, onlyFile, blockers, evidenceOf, addSecondChannel } from './helpers/fixture.mjs';

async function run(workspaceDir, specValue, extra = []) {
  const specPath = await writeSpec(specValue);
  return runGate({ gate: GATE, checks, argv: argv(specPath, workspaceDir, extra) });
}

test('the fixture repository passes every check', async () => {
  const dir = await workspace();
  const { result, exitCode } = await run(dir, await spec());
  assert.deepEqual(result.findings, [], evidenceOf(result));
  assert.equal(result.passed, true);
  assert.equal(exitCode, 0);
  assert.equal(result.gate, 'ci-xml');
  assert.equal(result.stageId, '02-brochure_site');
});

test('an empty SEORouteKey is a blocker naming the acceptance id', async () => {
  const dir = await workspace();
  const file = await onlyFile(path.dirname(await onlyFile(ci(dir, 'AcmeWeb', 'cms.contentitemcommondata', 'about-b2'))));
  await edit(file, (text) => text.replace(/<SEORouteKey>[\s\S]*?<\/SEORouteKey>/, '<SEORouteKey />'));
  const { result, exitCode } = await run(dir, await spec(), ['--only', 'routeKeys']);
  assert.equal(exitCode, 1);
  assert.equal(blockers(result).length, 1);
  assert.equal(result.findings[0].requirement, 'A-02-07');
  assert.match(result.findings[0].evidence, /SEORouteKey is empty on \/Home\/About/);
});

test('two pages sharing a URL path in one language is a blocker', async () => {
  const dir = await workspace();
  const file = ci(dir, 'AcmeWeb', 'cms.webpageurlpath', 'contact-e5', 'contact-e5_en.xml');
  await edit(file, (text) => text.replace('<WebPageUrlPath>contact</WebPageUrlPath>', '<WebPageUrlPath>about</WebPageUrlPath>'));
  const { result, exitCode } = await run(dir, await spec(), ['--only', 'urlPaths']);
  assert.equal(exitCode, 1);
  assert.equal(result.findings[0].requirement, 'A-02-05');
  assert.match(result.findings[0].evidence, /URL path '\/about' is used twice in language 'en'/);
});

test('the root route is satisfied by the channel home page under its own slug — an empty slug cannot be created', async () => {
  // Both real builds served / through WebsiteChannelHomePage=/Home with the item's URL path 'home'; the API rejects ''.
  const dir = await workspace();
  await edit(ci(dir, 'AcmeWeb', 'cms.webpageurlpath', 'home-a1', 'home-a1_en.xml'), (text) =>
    text.replace('<WebPageUrlPath></WebPageUrlPath>', '<WebPageUrlPath>home</WebPageUrlPath>'),
  );
  const { result, exitCode } = await run(dir, await spec(), ['--only', 'urlPaths']);
  assert.deepEqual(result.findings, [], evidenceOf(result));
  assert.equal(exitCode, 0);
});

test('a non-primary language root is satisfied by the channel home page under its own slug', async () => {
  // portalsite stage 03: the English home is stored as `en/home`, served at `/en`; the API refuses `urlSlug: "en"` as a
  // conflict with the content language and the gate wanted a row spelled `en`.
  const dir = await workspace();
  await edit(ci(dir, 'AcmeWeb', 'cms.webpageurlpath', 'home-a1', 'home-a1_cs.xml'), (text) =>
    text.replace('<WebPageUrlPath>cs</WebPageUrlPath>', '<WebPageUrlPath>cs/home</WebPageUrlPath>'),
  );
  const { result, exitCode } = await run(dir, await spec(), ['--only', 'urlPaths']);
  assert.deepEqual(result.findings, [], evidenceOf(result));
  assert.equal(exitCode, 0);
});

test('a root route whose channel home page names no item is still a blocker', async () => {
  const dir = await workspace();
  await edit(ci(dir, 'AcmeWeb', 'cms.webpageurlpath', 'home-a1', 'home-a1_en.xml'), (text) =>
    text.replace('<WebPageUrlPath></WebPageUrlPath>', '<WebPageUrlPath>home</WebPageUrlPath>'),
  );
  await edit(await onlyFile(ci(dir, 'AcmeWeb', 'cms.websitechannel', 'acmeweb')), (text) =>
    text.replace('<WebsiteChannelHomePage>/Home</WebsiteChannelHomePage>', '<WebsiteChannelHomePage>/Nowhere</WebsiteChannelHomePage>'),
  );
  const { result, exitCode } = await run(dir, await spec(), ['--only', 'urlPaths']);
  assert.equal(exitCode, 1);
  assert.match(result.findings[0].evidence, /no canonical URL path '\/' for route 'home'/);
});

test('a URL path count keyed Channel:culture, as ingest writes it, is asserted', async () => {
  const dir = await workspace();
  const value = await spec();
  value.expected.routesPerChannelLanguage = { 'AcmeWeb:en-US': 99 };
  const { result, exitCode } = await run(dir, value, ['--only', 'urlPaths']);
  assert.equal(exitCode, 1);
  assert.match(result.findings[0].evidence, /AcmeWeb en-US: expected 99 URL paths, found \d+/);
});

test('a page-item count that disagrees with the spec is a blocker', async () => {
  const dir = await workspace();
  await rm(ci(dir, 'AcmeWeb', 'cms.webpageitem', 'contact-e5.xml'));
  const { result, exitCode } = await run(dir, await spec(), ['--only', 'pageItemCount']);
  assert.equal(exitCode, 1);
  assert.equal(result.findings[0].requirement, 'A-02-03');
  assert.match(result.findings[0].evidence, /expected 5 page items, found 4/);
});

test('two siblings with the same order is a blocker — a new page lands first', async () => {
  const dir = await workspace();
  await edit(ci(dir, 'AcmeWeb', 'cms.webpageitem', 'contact-e5.xml'), (text) =>
    text.replace('<WebPageItemOrder>4</WebPageItemOrder>', '<WebPageItemOrder>2</WebPageItemOrder>'),
  );
  const { result, exitCode } = await run(dir, await spec(), ['--only', 'tree']);
  assert.equal(exitCode, 1);
  assert.equal(result.findings[0].requirement, 'A-02-04');
  assert.match(result.findings[0].evidence, /sibling order 2 is used more than once/);
});

test('an unpublished language variant is a blocker, not a 200', async () => {
  const dir = await workspace();
  await edit(ci(dir, 'AcmeWeb', 'cms.contentitemlanguagemetadata', 'about-b2_de.xml'), (text) =>
    text.replace(
      '<ContentItemLanguageMetadataLatestVersionStatus>2<',
      '<ContentItemLanguageMetadataLatestVersionStatus>0<',
    ),
  );
  const { result, exitCode } = await run(dir, await spec(), ['--only', 'published']);
  assert.equal(exitCode, 1);
  assert.equal(result.findings[0].requirement, 'A-02-06');
  assert.match(result.findings[0].evidence, /not published \(LatestVersionStatus 0\)/);
});

test('a widget property holding page copy is a blocker', async () => {
  const dir = await workspace();
  const file = await onlyFile(path.dirname(await onlyFile(ci(dir, 'AcmeWeb', 'cms.contentitemcommondata', 'home-a1'))));
  const copy =
    'Acme Ltd has spent twelve years building machines that one person can open with one tool, and the ' +
    'warranty says so in writing rather than in a brochure that nobody keeps.';
  assert.ok(copy.length > 120);
  await edit(file, (text) => text.replace('"eyebrow": "Home"', `"eyebrow": ${JSON.stringify(copy)}`));
  const { result, exitCode } = await run(dir, await spec(), ['--only', 'contentItemFirst']);
  assert.equal(exitCode, 1);
  assert.equal(result.findings[0].requirement, 'A-02-10');
  assert.match(result.findings[0].evidence, /Acme\.Widgets\.HeroBanner\.eyebrow holds \d+ characters of copy/);
});

test('a hand-typed internal URL in a widget property is a blocker', async () => {
  const dir = await workspace();
  const file = await onlyFile(path.dirname(await onlyFile(ci(dir, 'AcmeWeb', 'cms.contentitemcommondata', 'home-a1'))));
  await edit(file, (text) => text.replace('"eyebrow": "Home"', '"eyebrow": "See <a href=\\"/about\\">about</a>"'));
  const { result, exitCode } = await run(dir, await spec(), ['--only', 'hardCodedUrls']);
  assert.equal(exitCode, 1);
  assert.equal(result.findings[0].requirement, 'A-02-11');
});

const ARTICLE_DATA = ['@global', 'contentitemdata.acme.article', 'articlespringlaunch_en', '00000012-0000-4000-8000-000000000012.xml'];

test('a tilde page link inside rich text is the platform form and passes', async () => {
  // The koukovistas content builder linked posts to each other as href="~/slug", which the site resolves at render; the gate called it hand-typed.
  const dir = await workspace();
  await edit(ci(dir, ...ARTICLE_DATA), (text) =>
    text.replace('<![CDATA[Acme Ltd opens its spring season', '<![CDATA[<p>Read <a href="~/about">about us</a> first.</p> Acme Ltd opens its spring season'),
  );
  const { result, exitCode } = await run(dir, await spec(), ['--only', 'hardCodedUrls']);
  assert.deepEqual(result.findings, [], evidenceOf(result));
  assert.equal(exitCode, 0);
});

test('a root-relative link inside rich text is still a hand-typed URL', async () => {
  const dir = await workspace();
  await edit(ci(dir, ...ARTICLE_DATA), (text) =>
    text.replace('<![CDATA[Acme Ltd opens its spring season', '<![CDATA[<p>Read <a href="/about">about us</a> first.</p> Acme Ltd opens its spring season'),
  );
  const { result, exitCode } = await run(dir, await spec(), ['--only', 'hardCodedUrls']);
  assert.equal(exitCode, 1);
  assert.match(result.findings[0].evidence, /ArticleBody/);
});

test('a tilde path in a plain text field is still a hand-typed URL', async () => {
  const dir = await workspace();
  await edit(ci(dir, ...ARTICLE_DATA), (text) => text.replace('<![CDATA[Spring launch]]>', '<![CDATA[~/about]]>'));
  const { result, exitCode } = await run(dir, await spec(), ['--only', 'hardCodedUrls']);
  assert.equal(exitCode, 1);
  assert.match(result.findings[0].evidence, /ArticleTitle/);
});

test('a page with no page template is a blocker, and a container is exempt', async () => {
  const dir = await workspace();
  const file = await onlyFile(path.dirname(await onlyFile(ci(dir, 'AcmeWeb', 'cms.contentitemcommondata', 'about-b2'))));
  await edit(file, (text) =>
    text.replace(/<ContentItemCommonDataVisualBuilderTemplateConfiguration>[\s\S]*?<\/ContentItemCommonDataVisualBuilderTemplateConfiguration>/, ''),
  );
  const { result, exitCode } = await run(dir, await spec(), ['--only', 'templates']);
  assert.equal(exitCode, 1);
  assert.equal(result.findings[0].requirement, 'A-02-09');
  assert.match(result.findings[0].evidence, /\/Home\/About \(en\): no page template/);
  assert.ok(!/\/Home\/News \(/.test(result.findings[0].evidence), 'the container must not be reported');
});

test('a widget the spec does not declare is a blocker', async () => {
  const dir = await workspace();
  const file = await onlyFile(path.dirname(await onlyFile(ci(dir, 'AcmeWeb', 'cms.contentitemcommondata', 'contact-e5'))));
  await edit(file, (text) => text.replace('"Acme.Widgets.HeroBanner"', '"Acme.Widgets.SomethingElse"'));
  const { result } = await run(dir, await spec(), ['--only', 'templates']);
  assert.match(evidenceOf(result), /widget 'Acme\.Widgets\.SomethingElse' is not declared/);
});

test('a second channel that references the first channel\'s items passes the reuse check', async () => {
  const dir = await workspace();
  const specValue = await addSecondChannel(dir, await spec(), { mode: 'shared' });
  const { result, exitCode } = await run(dir, specValue, ['--only', 'reuse']);
  assert.deepEqual(result.findings, [], evidenceOf(result));
  assert.equal(exitCode, 0);
});

test('a second channel that copied the items instead is a blocker on both counts', async () => {
  const dir = await workspace();
  const specValue = await addSecondChannel(dir, await spec(), { mode: 'copied' });
  const { result, exitCode } = await run(dir, specValue, ['--only', 'reuse']);
  assert.equal(exitCode, 1);
  const evidence = evidenceOf(result);
  assert.match(evidence, /sharedRatio = 0\/2 = 0\.00, below the required 0\.4/);
  assert.match(evidence, /HeroHomeBanner.*HeroHomeBannerDe|HeroHomeBannerDe.*HeroHomeBanner/s);
  assert.match(evidence, /are \d+% the same text/);
});

test('a detected second property has no shared-copy floor', async () => {
  // eventsite Europe: a separate site shares types and widgets, not the first site's copy.
  const dir = await workspace();
  const specValue = await addSecondChannel(dir, await spec(), { mode: 'copied' });
  specValue.secondChannel = { ...specValue.secondChannel, kind: 'detected' };
  const { result } = await run(dir, specValue, ['--only', 'reuse']);
  assert.doesNotMatch(evidenceOf(result), /sharedRatio = 0\/2/, 'no ratio floor for a detected property');
  assert.match(evidenceOf(result), /are \d+% the same text/, 'a copy is still a copy');
});

test('an unknown --only is a gate execution failure, exit code 2', async () => {
  const dir = await workspace();
  const { result, exitCode } = await run(dir, await spec(), ['--only', 'nonsense']);
  assert.equal(exitCode, 2);
  assert.equal(result.findings[0].requirement, 'gate ci-xml executable');
  assert.match(result.findings[0].evidence, /no such check/);
});

test('a workspace with no CI repository is a gate execution failure, exit code 2', async () => {
  const dir = await workspace();
  await rm(ci(dir), { recursive: true, force: true });
  const { result, exitCode } = await run(dir, await spec());
  assert.equal(exitCode, 2);
  assert.match(result.findings[0].evidence, /No CI repository under/);
});

test('after a green stage, only near-duplicates that involve an added item are graded', async () => {
  // eventsite stage 04: stage 02's FAQ and logo sets repeat the live site's copy and were green; only a copy
  // the later stage made is faked reuse.
  const { mkdtemp, mkdir, writeFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { execFileSync } = await import('node:child_process');
  const { addedSinceLastGreen, pairsTouching } = await import('../ci-repo.mjs');
  const dir = await mkdtemp(path.join(tmpdir(), 'reuse-'));
  const root = path.join(dir, 'App_Data', 'CIRepository');
  const git = (...args) => execFileSync('git', ['-C', dir, ...args], { stdio: 'ignore' });
  await mkdir(path.join(root, '@global'), { recursive: true });
  await writeFile(path.join(root, '@global', 'faq-a.xml'), '<a/>');
  await writeFile(path.join(root, '@global', 'faq-b.xml'), '<b/>');
  git('init', '-q'); git('-c', 'user.email=t@t', '-c', 'user.name=t', 'add', '.');
  git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'stage 02'); git('tag', 'stage-02-green');
  await writeFile(path.join(root, '@global', 'faq-copy.xml'), '<c/>');

  const added = addedSinceLastGreen(dir, root);
  assert.deepEqual([...added], ['@global/faq-copy.xml']);
  const item = (rel) => ({ rel });
  const pairs = [
    { a: item('@global/faq-a.xml'), b: item('@global/faq-b.xml') },
    { a: item('@global/faq-a.xml'), b: item(path.join('@global', 'faq-copy.xml')) },
  ];
  assert.deepEqual(pairsTouching(pairs, added), [pairs[1]]);
  assert.deepEqual(pairsTouching(pairs, undefined), pairs, 'without a green tag every pair is graded');
  assert.equal(addedSinceLastGreen(path.join(tmpdir(), 'no-such-workspace'), root), undefined);
});

test('a content language without a flag icon is a minor finding', async () => {
  const dir = await workspace();
  await edit(path.join(dir, 'Acme.Web', 'App_Data', 'CIRepository', '@global', 'cms.contentlanguage', 'cs.xml'), (text) =>
    text.replace(/\s*<ContentLanguageFlagIconName>[^<]*<\/ContentLanguageFlagIconName>/, ''),
  );
  const { result, exitCode } = await run(dir, await spec(), ['--only', 'languageFlags']);
  assert.equal(exitCode, 0);
  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].severity, 'minor');
  assert.match(result.findings[0].evidence, /No ContentLanguageFlagIconName on: cs-CZ/);
});

test('a home page that shares its page type, or lacks the xp-home icon, is a minor finding', async () => {
  const dir = await workspace();
  const repo = path.join(dir, 'Acme.Web', 'App_Data', 'CIRepository');
  await edit(path.join(repo, 'AcmeWeb', 'cms.contentitem', 'about-b2.xml'), (text) =>
    text.replace('<CodeName>Acme.StandardContentPage</CodeName>', '<CodeName>Acme.HomePage</CodeName>'),
  );
  await edit(path.join(repo, '@global', 'cms.contenttype', 'acme.homepage.xml'), (text) =>
    text.replace('<ClassIconClass>xp-home</ClassIconClass>', '<ClassIconClass>xp-doc</ClassIconClass>'),
  );
  const { result, exitCode } = await run(dir, await spec(), ['--only', 'homePageType']);
  assert.equal(exitCode, 0);
  assert.equal(result.findings[0].severity, 'minor');
  assert.match(result.findings[0].evidence, /Acme\.HomePage is also used by \/Home\/About/);
  assert.match(result.findings[0].evidence, /has icon 'xp-doc', not xp-home/);
});
