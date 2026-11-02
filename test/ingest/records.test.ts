import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import type { SourceInventory, SourcePage } from '../../src/ingest/inventory.ts';
import { fieldValue, readKenticoPageData } from '../../src/ingest/platforms/kentico/records.ts';
import { fetchTitle, liveParents, sitemapPaths, sourceHostsOf, titleOf, writeMigrationRecords, type MigrationRecord } from '../../src/ingest/records.ts';

const page = (over: Partial<SourcePage> & Pick<SourcePage, 'nodeId' | 'urlPath' | 'treePath'>): SourcePage => ({
  id: `${over.nodeId}:en-US`, parentNodeId: null, level: over.treePath.split('/').length - 1, order: 1, contentType: 'Acme.Page', culture: 'en-US',
  name: over.urlPath, inMenu: false, published: true, secured: false, template: null, widgets: [], sections: [], ...over,
});

test('live parents skip an unpublished page and pass a folder the page list does not hold', () => {
  const all = [
    page({ nodeId: 1, urlPath: '/blog', treePath: '/blog' }),
    page({ nodeId: 2, parentNodeId: 1, urlPath: '/blog/drafts', treePath: '/blog/drafts', published: false }),
    page({ nodeId: 3, parentNodeId: 2, urlPath: '/blog/post-a', treePath: '/blog/drafts/post-a' }),
    // node 9 is a URL-less folder (/blog/2019-07): not in the page list at all
    page({ nodeId: 4, parentNodeId: 9, urlPath: '/blog/post-b', treePath: '/blog/2019-07/post-b' }),
    page({ nodeId: 5, urlPath: '/about', treePath: '/about' }),
  ];
  const live = all.filter((p) => p.published);
  assert.deepEqual(Object.fromEntries(liveParents(all, live)), { '1:en-US': null, '3:en-US': '1:en-US', '4:en-US': '1:en-US', '5:en-US': null });
});

test('source hosts: every domain the site answers on, the administration host also as the site host', () => {
  assert.deepEqual(sourceHostsOf(['admin.www.acme.com', 'http://localhost:5000'], 'http://localhost:5000'), ['admin.www.acme.com', 'localhost:5000', 'www.acme.com']);
});

test('titles and sitemap paths are read as a visitor sees them', () => {
  assert.equal(titleOf('<html><head><title>\n  A &amp; B &#8211; Acme </title></head></html>'), 'A & B – Acme');
  assert.deepEqual([...sitemapPaths('<urlset><url><loc>https://acme.test/About/</loc></url><url><loc> https://acme.test/ </loc></url></urlset>')], ['/about', '/']);
});

test('a rate limit is waited out, a lowercase redirect is the same page, any other redirect is recorded', async () => {
  const calls: string[] = [];
  const responses: Record<string, Response[]> = {
    'http://src.test/About': [new Response('', { status: 429, headers: { 'retry-after': '0' } }), new Response('', { status: 301, headers: { location: '/about' } })],
    'http://src.test/about': [new Response('<title>About | Acme</title>', { status: 200 })],
    'http://src.test/old': [new Response('', { status: 302, headers: { location: 'https://docs.acme.test/' } })],
  };
  const fetcher = (async (url: string) => {
    calls.push(url);
    return responses[url].shift()!;
  }) as unknown as typeof fetch;
  assert.deepEqual(await fetchTitle('http://src.test/About', fetcher), { status: 200, title: 'About | Acme' });
  assert.deepEqual(await fetchTitle('http://src.test/old', fetcher), { status: 302, title: '', redirectTo: 'https://docs.acme.test/' });
  assert.deepEqual(calls, ['http://src.test/About', 'http://src.test/About', 'http://src.test/about', 'http://src.test/old']);
});

test('KX13 page data: the coupled row by the type table, Page Builder and template parsed, binary left out', async () => {
  const pages = [page({ nodeId: 7, urlPath: '/post', treePath: '/post', contentType: 'Acme.Post' })];
  const sql: string[] = [];
  const query = async (text: string) => {
    sql.push(text);
    if (text.includes('FROM CMS_Document')) {
      return [
        { DocumentNodeID: 7, DocumentCulture: 'en-US', DocumentGUID: 'D-1', NodeGUID: 'N-1', DocumentForeignKeyValue: 3, ClassName: 'Acme.Post', DocumentPageBuilderWidgets: '{"editableAreas":[]}', DocumentPageTemplateConfiguration: '' },
        { DocumentNodeID: 8, DocumentCulture: 'en-US', DocumentGUID: 'D-2', NodeGUID: 'N-2', DocumentForeignKeyValue: 4, ClassName: 'Acme.Post', DocumentPageBuilderWidgets: null, DocumentPageTemplateConfiguration: null },
      ];
    }
    if (text.includes('FROM CMS_Class')) return [{ ClassName: 'Acme.Post', ClassTableName: 'Acme_Post' }];
    if (text.includes('identity_columns')) return [{ N: 'PostID' }];
    return [{ PostID: 3, Title: 'Hello', Picture: new Uint8Array([1]) }];
  };
  const data = await readKenticoPageData({ kind: 'server', server: 'x' } as never, 'db', pages, query);
  assert.deepEqual(data.get('7:en-US'), { keys: { nodeGuid: 'n-1', documentGuid: 'd-1' }, fields: { PostID: 3, Title: 'Hello' }, pageBuilder: { editableAreas: [] }, template: null });
  assert.equal(data.has('8:en-US'), false);
  assert.match(sql.at(-1)!, /SELECT \* FROM \[Acme_Post\]/);
  assert.equal(fieldValue(new Date('2020-01-02T00:00:00Z')), '2020-01-02T00:00:00.000Z');
});

test('records: every live page, its title, sitemap membership and parent; the slice marked designed', async (t) => {
  const out = await mkdtemp(path.join(tmpdir(), 'kfb-records-'));
  t.after(() => rm(out, { recursive: true, force: true }));
  const pages = [
    page({ nodeId: 1, urlPath: '/', treePath: '/home' }),
    page({ nodeId: 2, urlPath: '/blog', treePath: '/blog' }),
    page({ nodeId: 3, parentNodeId: 2, urlPath: '/blog/post', treePath: '/blog/post' }),
    page({ nodeId: 4, urlPath: '/secret', treePath: '/secret', secured: true }),
    page({ nodeId: 5, urlPath: '/draft', treePath: '/draft', published: false }),
  ];
  const inventory = { source: { platform: 'kx13', root: out }, sites: [{ domains: ['www.acme.test'] }], components: [] } as unknown as SourceInventory;
  const index = await writeMigrationRecords({
    out, inventory, pages, culture: 'en-US', url: 'http://localhost:1',
    slice: { pages: [{ id: '1:en-US' }] } as never,
    data: new Map([['3:en-US', { keys: { nodeGuid: 'n3' }, fields: { Title: 'Post' }, pageBuilder: null, template: null }]]),
    fetchPage: async (url) => (url.endsWith('/blog') ? { status: 301, title: '', redirectTo: '/news' } : { status: 200, title: `T ${url.split('/').pop()}` }),
    fetchSitemap: async () => '<urlset><url><loc>http://localhost:1/blog/post</loc></url></urlset>',
  });
  assert.deepEqual(index.counts, { pages: 5, live: 3, designed: 1, toMigrate: 2, unpublished: 1, secured: 1 });
  assert.deepEqual(index.sourceHosts, ['localhost:1', 'www.acme.test']);
  const record = JSON.parse(await readFile(path.join(out, 'migration', 'records', '3-en-US.json'), 'utf8')) as MigrationRecord;
  assert.equal(record.parentId, '2:en-US');
  assert.equal(record.title, 'T post');
  assert.equal(record.inSitemap, true);
  assert.deepEqual(record.fields, { Title: 'Post' });
  assert.equal(index.records.find((r) => r.id === '2:en-US')!.redirectTo, '/news');
});
