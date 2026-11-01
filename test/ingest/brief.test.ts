// From an ingested site to a brief: the page list (home, inherited sign-in), the slice, the capture's references, and
// kfb prepare --source ingest:<dir> on a synthetic ingest folder (a rendered home page with a mega menu, one detail
// page, a stylesheet and an image).
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, it } from 'node:test';

import { prepareBrief } from '../../src/brief/adapters/index.ts';
import { archetypeId, archetypeOfPage, SOURCE_MODEL_DOC, sourceModelDocument } from '../../src/brief/adapters/ingest.ts';
import { initBrief } from '../../src/brief/init.ts';
import { listFilesRecursive, loadBrief } from '../../src/brief/load.ts';
import { archiveDirOf, assetName, rewriteCss, rewriteReferences, SOURCE_ORIGIN } from '../../src/ingest/capture.ts';
import { briefFormsInventory } from '../../src/forms/feature.ts';
import { newInventory, type FormFieldEntry, type SourcePage } from '../../src/ingest/inventory.ts';
import { readKenticoPages, urlPathOf } from '../../src/ingest/platforms/kentico/pages.ts';
import { selectSlice } from '../../src/ingest/slice.ts';
import { resolveSqlTarget } from '../../src/platform/sql/index.ts';
import { tempDir } from '../brief/helpers.ts';

const page = (over: Partial<SourcePage> & Pick<SourcePage, 'nodeId' | 'urlPath' | 'contentType'>): SourcePage => ({
  id: `${over.nodeId}:en-US`, parentNodeId: 1, treePath: over.urlPath, level: over.urlPath.split('/').length - 1, order: over.nodeId, culture: 'en-US',
  name: over.urlPath, inMenu: false, published: true, secured: false, template: null, widgets: [], sections: [], ...over,
});

describe('the page list', () => {
  it('serves the home page at / and inherits the sign-in flag down the tree', async () => {
    assert.deepEqual(['', '/', 'about/team', '/about/team/'].map(urlPathOf), ['/', '/', '/about/team', '/about/team']);
    const query = async (sql: string) => {
      if (/FROM CMS_Document d\s+JOIN CMS_Tree/.test(sql) && /PageUrlPath/.test(sql)) {
        return [
          { NodeID: 2, NodeParentID: 1, NodeAliasPath: '/Home', NodeLevel: 1, NodeOrder: 1, ClassName: 'Acme.Home', DocumentID: 10, DocumentCulture: 'en-US', DocumentName: 'Home', UrlPath: 'home', Published: 1, Template: null },
          { NodeID: 4, NodeParentID: 3, NodeAliasPath: '/Members/Area', NodeLevel: 2, NodeOrder: 1, ClassName: 'Acme.Page', DocumentID: 11, DocumentCulture: 'en-US', DocumentName: 'Area', UrlPath: 'members/area', Published: 1, Template: 'Acme.PageTemplate' },
        ];
      }
      if (/OPENJSON/.test(sql)) return [{ DocumentID: 10, Kind: 'widget', Identifier: 'Acme.Hero' }, { DocumentID: 10, Kind: 'section', Identifier: 'Acme.Columns' }, { DocumentID: 10, Kind: 'form', Identifier: 'ContactUs' }];
      if (/CMSHomePagePath/.test(sql)) return [{ SiteID: null, KeyValue: null }, { SiteID: 1, KeyValue: '/Home' }];
      if (/FROM CMS_Tree`?$|IsSecuredNode FROM CMS_Tree/.test(sql)) return [{ NodeID: 1, NodeParentID: null, IsSecuredNode: null }, { NodeID: 2, NodeParentID: 1, IsSecuredNode: null }, { NodeID: 3, NodeParentID: 1, IsSecuredNode: true }, { NodeID: 4, NodeParentID: 3, IsSecuredNode: null }];
      throw new Error(`unexpected: ${sql.slice(0, 60)}`);
    };
    const pages = await readKenticoPages(resolveSqlTarget('localhost'), 'Acme', query);
    assert.deepEqual(pages.map((p) => [p.urlPath, p.secured, p.widgets, p.sections, p.template, p.forms]), [
      ['/', false, ['Acme.Hero'], ['Acme.Columns'], null, ['ContactUs']],
      ['/members/area', true, [], [], 'Acme.PageTemplate', undefined],
    ]);
  });
});

describe('the slice', () => {
  const pages: SourcePage[] = [
    page({ nodeId: 2, urlPath: '/', contentType: 'Acme.Home', widgets: ['Hero'] }),
    page({ nodeId: 3, urlPath: '/blog', contentType: 'Acme.Page', template: 'Acme.ListingTemplate', widgets: ['List'] }),
    ...Array.from({ length: 25 }, (_, i) => page({ nodeId: 100 + i, parentNodeId: 3, urlPath: `/blog/post-${i}`, contentType: 'Acme.Post', template: 'Acme.PostTemplate', widgets: i === 7 ? ['Share', 'Quote'] : ['Share'] })),
    page({ nodeId: 4, urlPath: '/about', contentType: 'Acme.Page', template: 'Acme.ContentTemplate', widgets: ['Hero', 'Map'] }),
    page({ nodeId: 5, urlPath: '/secret', contentType: 'Acme.Page', template: 'Acme.SecretTemplate', secured: true }),
    page({ nodeId: 6, urlPath: '/draft', contentType: 'Acme.Page', template: 'Acme.DraftTemplate', published: false }),
  ];

  it('covers every template, widget and page type an anonymous visitor can see, with navigation first and real ancestors', () => {
    const slice = selectSlice(pages, { culture: 'en-US', navigationPaths: ['/about/', '/nowhere'] });
    const paths = slice.pages.map((p) => p.urlPath);
    assert.ok(paths.includes('/') && paths.includes('/about') && paths.includes('/blog/post-7'), paths.join(' '));
    assert.equal(slice.pages.find((p) => p.urlPath === '/about')?.reason, 'linked from the navigation');
    assert.equal(slice.pages.find((p) => p.urlPath === '/blog')?.reason.startsWith('covers') || slice.pages.find((p) => p.urlPath === '/blog')?.reason.startsWith('ancestor'), true);
    // A second post because the type is large; the secured and the unpublished page are never chosen.
    assert.equal(slice.pages.filter((p) => p.contentType === 'Acme.Post').length, 2);
    assert.equal(paths.includes('/secret') || paths.includes('/draft'), false);
    assert.deepEqual(slice.coverage.templates, { covered: 3, total: 3, missing: [] });
    assert.deepEqual(slice.coverage.widgets, { covered: 5, total: 5, missing: [] });
  });
});

describe('the capture', () => {
  it('names assets flatly and points references at the archive', () => {
    assert.match(assetName('https://res.cdn.test/image/upload/v1/hero', 'image/webp'), /^[0-9a-f]{8}-hero\.webp$/);
    assert.match(assetName('http://localhost:5000/dist/main.css?v=2', 'text/css; charset=utf-8'), /^[0-9a-f]{8}-main\.css$/);
    assert.deepEqual(['/', '/about/team'].map(archiveDirOf), ['archive', 'archive/about/team']);
    const assets = new Map([['http://localhost:5000/dist/main.css', 'a1-main.css'], ['https://res.cdn.test/hero.webp', 'b2-hero.webp'], ['http://localhost:5000/fonts/x.woff2', 'c3-x.woff2']]);
    const pages = new Map([['/', 'archive'], ['/about', 'archive/about']]);
    const html = '<link rel="stylesheet" href="/dist/main.css"><img src="https://res.cdn.test/hero.webp" srcset="https://res.cdn.test/hero.webp 1x, /other.png 2x">'
      + '<a href="/">Home</a><a href=\'/about#team\'>About</a><a href="/pricing?x=1">Pricing</a><a href="https://elsewhere.test/">Out</a><div style="background:url(/dist/../fonts/x.woff2)"></div>';
    assert.equal(rewriteReferences(html, 'http://localhost:5000/about', 'archive/about', assets, pages),
      '<link rel="stylesheet" href="../../assets/a1-main.css"><img src="../../assets/b2-hero.webp" srcset="../../assets/b2-hero.webp 1x, https://source.invalid/other.png 2x">'
      + `<a href="../page.html">Home</a><a href="page.html#team">About</a><a href="${SOURCE_ORIGIN}/pricing?x=1">Pricing</a><a href="https://elsewhere.test/">Out</a><div style="background:url(../../assets/c3-x.woff2)"></div>`);
    assert.equal(rewriteCss('@font-face{src:url("../fonts/x.woff2")}a{background:url(data:image/png;base64,AA)}', 'http://localhost:5000/dist/main.css', assets),
      '@font-face{src:url("c3-x.woff2")}a{background:url(data:image/png;base64,AA)}');
  });
});

describe('kfb prepare --source ingest', () => {
  it('turns archetypes, menus and provenance into the source\'s, and never lets a local address into the brief', async (t) => {
    const root = await tempDir(t);
    const ingest = path.join(root, 'ingest');
    const capture = path.join(ingest, 'capture');
    const write = async (relative: string, text: string) => {
      await mkdir(path.dirname(path.join(ingest, relative)), { recursive: true });
      await writeFile(path.join(ingest, relative), text, 'utf8');
    };
    const inventory = newInventory('kx13', 'C:/src/acme', ['test']);
    inventory.coverage = { code: true, database: true };
    inventory.sites = [{ codeName: 'Acme', displayName: 'Acme', domains: [], cultures: ['en-US', 'de-DE'], defaultCulture: 'en-US', source: {} }];
    inventory.contentTypes = [
      { codeName: 'Acme.Post', displayName: 'Post', kind: 'page', inherits: null, fields: [{ name: 'Title', dataType: 'text', required: true, size: 200, editor: 'TextBoxControl', caption: 'Title', defaultValue: null }], usage: { total: 25 }, renderedBy: ['PostController.Index'], source: {} },
      { codeName: 'Acme.Faq', displayName: 'FAQ', kind: 'reusable', inherits: null, fields: [], usage: { total: 300 }, renderedBy: [], source: {} },
      { codeName: 'CMS.User', displayName: 'User', kind: 'system', inherits: null, fields: [], usage: null, renderedBy: [], source: {} },
    ];
    const form = (codeName: string, fields: FormFieldEntry[]) => ({
      codeName, displayName: codeName, contentType: `bizform.${codeName}`, submissions: 3, lastModified: null, afterSubmit: 'message' as const,
      notificationRecipients: 1, autoresponder: false, submitText: 'Send', fields, source: {},
    });
    inventory.forms = [
      form('Subscribe', [
        { name: 'Email', label: 'Business email', component: 'Kentico.EmailInput', dataType: 'text', required: true },
        { name: 'Country', label: 'Country', component: 'CountrySelector', dataType: 'text', required: false },
        { name: 'Captcha', label: null, component: 'InvisibleRecaptchaV3', dataType: 'text', required: false },
      ]),
      form('Webinar', []),
    ];
    await write('inventory/source-inventory.json', JSON.stringify(inventory));
    await write('inventory/pages.json', JSON.stringify({ pages: [
      page({ nodeId: 2, urlPath: '/', contentType: 'Acme.Home' }),
      page({ nodeId: 101, urlPath: '/blog/hello', contentType: 'Acme.Post', template: 'Acme.BlogPostTemplate', forms: ['Subscribe'] }),
      page({ nodeId: 102, urlPath: '/blog/other', contentType: 'Acme.Post', template: 'Acme.BlogPostTemplate', forms: ['Subscribe', 'Webinar'] }),
    ] }));
    const header = '<header><nav><ul><li><div class="trigger">Platform</div><ul><li><a href="blog/hello/page.html">Hello</a></li><li><a href="https://source.invalid/pricing">Pricing</a></li></ul></li><li><a href="https://source.invalid/demo">Demo</a></li></ul></nav></header>';
    await write('capture/crawl.json', JSON.stringify({ url: 'http://localhost:5000/' }));
    await write('capture/assets-map.json', JSON.stringify({ 'http://localhost:5000/main.css': 'assets/a1-main.css', 'http://localhost:5000/img/quote.svg': 'assets/b2-quote.svg' }));
    await write('capture/assets/a1-main.css', 'body{color:#112233;font-family:Inter}h1{color:#112233;background:url(b2-quote.svg)}');
    await write('capture/assets/b2-quote.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>');
    await write('capture/archive/metadata.json', JSON.stringify({ url: 'http://localhost:5000/' }));
    await write('capture/archive/rendered.html', `<html lang="en"><head><title>Home | Acme</title><link rel="stylesheet" href="../assets/a1-main.css"></head><body>${header}<main><h1>Welcome</h1><p>Hello <a href="https://source.invalid/pricing">pricing</a>.</p></main></body></html>`);
    await write('capture/archive/blog/hello/metadata.json', JSON.stringify({ url: 'http://localhost:5000/blog/hello' }));
    await write('capture/archive/blog/hello/rendered.html', `<html lang="en"><head><title>Hello | Acme</title><link rel="stylesheet" href="../../../assets/a1-main.css"></head><body>${header.replace(/blog\/hello\/page\.html/g, 'page.html')}<main><h1>Hello</h1><p>A post.</p></main></body></html>`);

    const brief = path.join(root, 'brief');
    await initBrief(brief, { brand: 'Acme', prefix: 'Acme' });
    const result = await prepareBrief(brief, { source: `ingest:${ingest}` });
    assert.equal(result.kind, 'ingest');
    assert.deepEqual(result.followUps.map((f) => [f.step, f.refs]), [['model', [SOURCE_MODEL_DOC]]]);
    const loaded = await loadBrief(brief);
    assert.deepEqual(loaded.problems, []);
    assert.equal(loaded.manifest.project.sourceUrl, undefined);
    const routes = loaded.routes!.routes;
    assert.deepEqual(routes.filter((r) => !r.container).map((r) => [r.routeKey, r.archetype]).sort(), [['blog/hello', 'blog-post'], ['home', 'home']]);
    assert.match(routes.find((r) => r.routeKey === 'blog/hello')!._prov.ref!, /inventory\/pages\.json#101:en-US/);
    const main = loaded.navigation!.menus.find((m) => m.id === 'main')!;
    assert.deepEqual(main.items, [{ label: 'Platform', children: [{ label: 'Hello', routeKey: 'blog/hello' }, { label: 'Pricing', href: '/pricing' }] }, { label: 'Demo', href: '/demo' }]);
    const files = await listFilesRecursive(brief);
    for (const file of files.filter((f) => /\.(md|json)$/.test(f) && !f.startsWith('sources/'))) {
      const text = await readFile(path.join(brief, ...file.split('/')), 'utf8');
      assert.equal(/localhost:5000|source\.invalid/.test(text), false, file);
    }
    const doc = await readFile(path.join(brief, ...SOURCE_MODEL_DOC.split('/')), 'utf8');
    assert.match(doc, /## Pages \(have a URL\)[\s\S]*### Post \(`Acme.Post`\)[\s\S]*\| `Title` \| text\(200\) \| yes \| TextBoxControl \| Title \|/);
    assert.match(doc, /## Content without a URL/);
    assert.equal(doc.includes('CMS.User'), false);
    assert.deepEqual(loaded.scope?.languages.detected ?? [], ['de-DE']);
    // The forms the slice shows, from the database: fields in order, the reCAPTCHA as the captcha, a custom component listed.
    const forms = briefFormsInventory(loaded)!;
    assert.deepEqual(forms.forms.map((f) => [f.codeName, f.routeKeys, f.pageCount, f.captcha, f.submitText]), [['Subscribe', ['blog/hello'], 2, 'recaptcha', 'Send']]);
    assert.deepEqual(forms.forms[0].fields.map((f) => [f.name, f.component, f.unsupported ?? null]), [
      ['Email', 'Email', null], ['Country', null, "the source's own form component CountrySelector"],
    ]);
    assert.ok(result.warnings.some((w) => /1 more form\(s\) are on live pages outside the slice/.test(w)));
  });

  it('names archetypes after templates, then page types', () => {
    assert.deepEqual(['Xperience.BlogPostTemplate', 'Acme.RobotsTxt', 'Acme.LLMSTxt', 'Acme.Page'].map(archetypeId), ['blog-post', 'robots-txt', 'llms-txt', 'page']);
    assert.equal(archetypeOfPage(page({ nodeId: 1, urlPath: '/', contentType: 'Acme.Home', template: 'Acme.HomeTemplate' })), 'home');
    assert.equal(sourceModelDocument(newInventory('kx13', 'x', []), []).startsWith('# The source content model'), true);
  });
});
