import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { migrationScope, routeKeyOf, routeTitleOf, writeMigrationStage } from '../../src/compile/migration.ts';
import { validateStageSpec } from '../../src/spec/validate.ts';

const designed = (routeKey: string, routePath: string, over: Record<string, unknown> = {}) => ({
  routeKey, archetype: 'inner', channel: 'Web', pageType: 'Acme.Page', template: 'Acme.Inner', parentRouteKey: null, navOrder: null,
  inSitemap: true, container: false, variants: { 'en-US': { path: routePath, title: routeKey } }, ...over,
});

async function fixture(t: { after: (fn: () => Promise<void>) => void }) {
  const root = await mkdtemp(path.join(tmpdir(), 'kfb-migration-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const previous = path.join(root, 'stages', '07-forms');
  await mkdir(path.join(previous, 'build_resources', 'content_model'), { recursive: true });
  await writeFile(path.join(previous, 'stage-spec.json'), JSON.stringify({
    schemaVersion: 2, stageId: '07-forms', stageNumber: '07', enabled: true, prefix: 'Acme', brand: 'Acme', primaryLanguage: 'en-US', languages: [{ culture: 'en-US', isPrimary: true, source: 'primary' }],
    channels: [{ codeName: 'Web', displayName: 'Web', portRole: 'primary', primaryLanguage: 'en-US', languages: ['en-US'] }],
    routes: [
      designed('home', '/', { archetype: 'home', template: 'Acme.Home' }),
      designed('blog/first', '/blog/first', { archetype: 'article', parentRouteKey: 'blog' }),
      designed('blog', '/blog', { archetype: 'container', pageType: 'Acme.Folder', template: 'Acme.Listing', container: true, inSitemap: false }),
    ],
    acceptance: [{ id: 'A-07-01', gate: 'forms', severity: 'blocker', check: 'x()', text: 'The contact form exists.' }],
    contentModelDocs: ['content-model.md', 'forms.md'], designFiles: [], expected: { pageItemsPerChannel: { Web: 3 }, routesPerChannelLanguage: { 'Web:en-US': 3 } },
    forms: { items: [], notifications: 'placeholder' },
  }), 'utf8');
  const ingest = path.join(root, 'ingest');
  await mkdir(path.join(ingest, 'migration', 'records'), { recursive: true });
  const record = (id: string, urlPath: string, contentType: string, extra: Record<string, unknown> = {}) => ({ id, file: `records/${id}.json`, urlPath, contentType, title: `${urlPath.split('/').pop()} | Acme`, parentId: null, designed: false, sourceStatus: 200, inSitemap: true, ...extra });
  await writeFile(path.join(ingest, 'migration', 'MIGRATION.json'), JSON.stringify({
    schemaVersion: 1, kind: 'migration-index', platform: 'kx13', culture: 'en-US', sourceHosts: ['www.acme.test'],
    counts: { pages: 9, live: 6, designed: 2, toMigrate: 4, unpublished: 2, secured: 1 },
    records: [
      record('1', '/', 'Acme.Home', { designed: true }),
      record('2', '/blog/first', 'Acme.Post', { designed: true }),
      record('3', '/blog/Second-Post', 'Acme.Post', { inSitemap: false }),
      record('4', '/events/2024/Thank-you', 'Acme.Generic', { sourceStatus: 500, title: '' }),
      record('5', '/old', 'Acme.Generic', { sourceStatus: 301, redirectTo: '/blog/first' }),
      record('6', '/blog', 'Acme.Folder'),
    ],
    sourceCode: [],
  }), 'utf8');
  return { root, previous, ingest, stageDir: path.join(root, 'stages', '08-migration') };
}

test('route keys and titles: lowercase, allowed characters, unique; the brand suffix is the layout\'s', () => {
  const taken = new Set(['about']);
  assert.equal(routeKeyOf('/About', taken), 'about-2');
  assert.equal(routeKeyOf('/webinars/Luxury-websites;-delivering', taken), 'webinars/luxury-websites-delivering');
  assert.equal(routeTitleOf('What A/B tests | Acme', 'name', 'Acme'), 'What A/B tests');
  assert.equal(routeTitleOf('', 'Thank you', 'Acme'), 'Thank you');
});

test('scope: an ingest with its own sitemap migrates everything; an owner sitemap or an explicit choice keeps to the design', () => {
  const sources = { schemaVersion: 1 as const, sources: [{ id: 'ingest', kind: 'ingest', ref: 'C:/in', adapter: 'ingest', adapterVersion: '1', importedAt: '' }] };
  const manifest = (source: string) => ({ sections: { sitemap: { status: 'present', _prov: { source } } } }) as never;
  assert.deepEqual(migrationScope({ sources, manifest: manifest('ingest') }), { decision: 'all-live', decidedBy: 'ingest-default', ingestDir: 'C:/in' });
  assert.equal(migrationScope({ sources, manifest: manifest('owner') }).decidedBy, 'owner-sitemap');
  assert.equal(migrationScope({ sources, manifest: manifest('ingest'), scope: { migration: { decision: 'designed-only' } } as never }).decision, 'designed-only');
  assert.equal(migrationScope({ manifest: manifest('sales-cli') }).decidedBy, 'no-ingest-source');
});

test('stage 08: every live page outside the slice is a route under its URL parent; missing levels are containers; redirects stay redirects', async (t) => {
  const f = await fixture(t);
  const result = await writeMigrationStage({ previousStageDir: f.previous, stageDir: f.stageDir, scope: { decision: 'all-live', decidedBy: 'ingest-default', ingestDir: f.ingest } });
  assert.deepEqual(result, { enabled: true, added: 2, redirects: 1 });
  const spec = JSON.parse(await readFile(path.join(f.stageDir, 'stage-spec.json'), 'utf8'));
  assert.deepEqual(validateStageSpec(spec).errors, []);
  const byPath = Object.fromEntries(spec.routes.map((r: { variants: Record<string, { path: string }> }) => [r.variants['en-US'].path, r]));
  // Shaped like the designed page of the same source type; titled without the brand.
  assert.deepEqual({ ...byPath['/blog/Second-Post'], variants: undefined }, {
    routeKey: 'blog/second-post', archetype: 'article', pageType: 'Acme.Page', template: 'Acme.Inner', channel: 'Web', parentRouteKey: 'blog',
    navOrder: null, inSitemap: false, container: false, variants: undefined,
  });
  assert.equal(byPath['/blog/Second-Post'].variants['en-US'].title, 'Second-Post');
  // /events and /events/2024 hold no live page: containers, shaped like the slice's own.
  assert.equal(byPath['/events'].container, true);
  assert.equal(byPath['/events'].pageType, 'Acme.Folder');
  assert.equal(byPath['/events/2024'].parentRouteKey, 'events');
  assert.equal(byPath['/events/2024/Thank-you'].parentRouteKey, 'events/2024');
  assert.equal(byPath['/old'], undefined);
  assert.deepEqual(spec.migration.redirects, [{ from: '/old', to: '/blog/first' }]);
  assert.deepEqual(spec.migration.notRenderedOnSource, [{ path: '/events/2024/Thank-you', status: 500 }]);
  assert.deepEqual(spec.expected.pageItemsPerChannel, { Web: 7 });
  assert.equal(spec.forms, undefined);
  assert.deepEqual(spec.contentModelDocs, ['content-model.md', 'migration.md']);
  assert.ok(spec.acceptance.length >= 10);
  assert.ok(spec.acceptance.every((a: { id: string }) => /^A-08-\d{2}$/.test(a.id)));
  assert.match(await readFile(path.join(f.stageDir, 'build_resources', 'content_model', 'migration.md'), 'utf8'), /\| Acme.Post \| 1 \| Acme.Page, article, Acme.Inner \|/);
  assert.ok((await readFile(path.join(f.stageDir, 'build_resources', 'migration', 'MIGRATION.json'), 'utf8')).length > 0);
});

test('stage 08 is disabled, with the reason, when there are no records or the scope keeps to the design', async (t) => {
  const f = await fixture(t);
  await rm(path.join(f.ingest, 'migration'), { recursive: true });
  const none = await writeMigrationStage({ previousStageDir: f.previous, stageDir: f.stageDir, scope: { decision: 'all-live', decidedBy: 'ingest-default', ingestDir: f.ingest } });
  assert.equal(none.enabled, false);
  assert.match(none.reason!, /kfb ingest records/);
  const spec = JSON.parse(await readFile(path.join(f.stageDir, 'stage-spec.json'), 'utf8'));
  assert.equal(spec.enabled, false);
  assert.deepEqual(validateStageSpec(spec).errors, []);
  const designedOnly = await writeMigrationStage({ previousStageDir: f.previous, stageDir: f.stageDir, scope: { decision: 'designed-only', decidedBy: 'owner-sitemap', ingestDir: f.ingest } });
  assert.equal(designedOnly.reason, 'The migration covers the designed pages only (owner-sitemap).');
});
