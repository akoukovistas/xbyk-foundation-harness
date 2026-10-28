// Ported from the POC's scripts/tests/workspace.Tests.ps1: Describe 'Add-RevisionRoute' and 'Add-AssetPublishItem'.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

import { addAssetPublishItem } from '../../src/spec/assets.ts';
import { addRevisionRoute } from '../../src/spec/revision.ts';

let dir = '';
before(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'kfb-spec-'));
});
after(async () => {
  await rm(dir, { recursive: true, force: true });
});

const BRIEF = [
  'Create the Register your interest page.',
  '```json revise-routes',
  '[{ "channel": "EuWeb", "routeKey": "register-your-interest", "path": "/register-your-interest", "title": "Register Your Interest",',
  '   "archetype": "form", "pageType": "Demo.DetailPage", "template": "Demo.Templates.Detail" }]',
  '```',
].join('\n');

async function writeSpec(name: string): Promise<string> {
  const specPath = path.join(dir, name);
  await writeFile(specPath, JSON.stringify({
    primaryLanguage: 'en-US',
    routes: [{ routeKey: 'home', channel: 'EuWeb', container: false, variants: { 'en-US': { path: '/' } } }],
    expected: { pageItemsPerChannel: { EuWeb: 1 }, routesPerChannelLanguage: { 'EuWeb:en-US': 1 } },
  }, null, 2), 'utf8');
  return specPath;
}

describe('Add-RevisionRoute', () => {
  it('adds the pages a revision brief declares, with their expected counts, once', async () => {
    const specPath = await writeSpec('revise.json');
    assert.deepEqual(await addRevisionRoute(specPath, BRIEF), ['register-your-interest']);
    const spec = JSON.parse(await readFile(specPath, 'utf8'));
    assert.equal(spec.expected.pageItemsPerChannel.EuWeb, 2);
    assert.equal(spec.expected.routesPerChannelLanguage['EuWeb:en-US'], 2);
    const added = spec.routes.find((r: { routeKey: string }) => r.routeKey === 'register-your-interest');
    assert.equal(added.variants['en-US'].path, '/register-your-interest');
    assert.equal((await addRevisionRoute(specPath, BRIEF)).length, 0);
    assert.equal((await addRevisionRoute(specPath, 'No new pages.')).length, 0);
  });

  // Port-specific: the route exactly as the POC writes it since af8653b: an empty menu path, not [null] (D-03).
  it('writes the route in the POC shape and refuses an entry missing a required field', async () => {
    const specPath = await writeSpec('shape.json');
    await addRevisionRoute(specPath, BRIEF, { eol: '\n' });
    const text = await readFile(specPath, 'utf8');
    const spec = JSON.parse(text);
    assert.deepEqual(spec.routes[1], {
      routeKey: 'register-your-interest', channel: 'EuWeb', archetype: 'form', pageType: 'Demo.DetailPage', template: 'Demo.Templates.Detail',
      parentRouteKey: null, container: false, inSitemap: true, navOrder: 0, menuPath: [],
      variants: { 'en-US': { path: '/register-your-interest', slug: 'register-your-interest', title: 'Register Your Interest', source: 'new' } },
    });
    assert.ok(text.endsWith('}\n') && !text.includes('\r'));
    await assert.rejects(
      addRevisionRoute(specPath, '```json revise-routes\n[{ "channel": "EuWeb", "routeKey": "x" }]\n```'),
      { message: `A revise-routes entry lacks 'path': {"channel":"EuWeb","routeKey":"x"}` },
    );
  });

  it('reads a string inSitemap as the boolean it names and refuses any other string (D-03)', async () => {
    const entry = (inSitemap: string) => '```json revise-routes\n' + JSON.stringify([{ channel: 'EuWeb', routeKey: 'thanks', path: '/thanks', title: 'Thanks', archetype: 'inner', pageType: 'Demo.DetailPage', template: 'Demo.Templates.Detail', inSitemap, menuPath: null }]) + '\n```';
    const specPath = await writeSpec('flag.json');
    await addRevisionRoute(specPath, entry('false'));
    const added = JSON.parse(await readFile(specPath, 'utf8')).routes.find((r: { routeKey: string }) => r.routeKey === 'thanks');
    assert.equal(added.inSitemap, false);
    assert.deepEqual(added.menuPath, []);
    await assert.rejects(addRevisionRoute(await writeSpec('flag-bad.json'), entry('no')), { message: "'no' is not a boolean; write true or false." });
  });

  it('treats a route key that differs only in case as already present', async () => {
    const specPath = await writeSpec('case.json');
    assert.deepEqual(await addRevisionRoute(specPath, BRIEF.replace('"routeKey": "register-your-interest"', '"routeKey": "HOME"')), []);
  });
});

describe('Add-AssetPublishItem', () => {
  it('publishes the content item asset files under the lowercase path, once', async () => {
    const csprojPath = path.join(dir, 'asset-publish.csproj');
    await writeFile(csprojPath, '<Project Sdk="Microsoft.NET.Sdk.Web"><ItemGroup><PackageReference Include="kentico.xperience.webapp" /></ItemGroup></Project>\n', 'utf8');
    assert.equal(await addAssetPublishItem(csprojPath), true);
    assert.equal(await addAssetPublishItem(csprojPath), false);
    const text = await readFile(csprojPath, 'utf8');
    const items = [...text.matchAll(/<None\b([^>]*)\/>/g)].map((m) => m[1]);
    assert.equal(items.length, 1);
    assert.match(items[0], /CopyToPublishDirectory="PreserveNewest"/);
    assert.match(items[0], /Link="assets\/contentitems\/[^"]*"/);
  });

  // Port-specific: on a project file in dotnet-new form the result is what the POC's XmlDocument.Save writes.
  it('adds the item group before </Project> in the file\'s own line endings', async () => {
    const csprojPath = path.join(dir, 'formatted.csproj');
    await writeFile(csprojPath, '<Project Sdk="Microsoft.NET.Sdk.Web">\r\n  <PropertyGroup>\r\n    <TargetFramework>net8.0</TargetFramework>\r\n  </PropertyGroup>\r\n</Project>\r\n', 'utf8');
    await addAssetPublishItem(csprojPath);
    assert.equal(
      await readFile(csprojPath, 'utf8'),
      '<Project Sdk="Microsoft.NET.Sdk.Web">\r\n  <PropertyGroup>\r\n    <TargetFramework>net8.0</TargetFramework>\r\n  </PropertyGroup>\r\n  <ItemGroup>\r\n' +
        '    <None Include="assets/contentitems/**" CopyToPublishDirectory="PreserveNewest" Link="assets/contentitems/%(RecursiveDir)%(Filename)%(Extension)" />\r\n' +
        '  </ItemGroup>\r\n</Project>',
    );
  });

  it('counts an existing item whatever the slash and case, but not one in a comment', async () => {
    const csprojPath = path.join(dir, 'existing.csproj');
    await writeFile(csprojPath, '<Project><ItemGroup><None Include="Assets\\ContentItems\\**" /></ItemGroup></Project>', 'utf8');
    assert.equal(await addAssetPublishItem(csprojPath), false);
    await writeFile(csprojPath, '<Project><!-- <None Include="assets/contentitems/**" /> --></Project>', 'utf8');
    assert.equal(await addAssetPublishItem(csprojPath), true);
  });
});
