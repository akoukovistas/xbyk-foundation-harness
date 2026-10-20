// The project-file edits must come out as XmlDocument.Save wrote them in the POC. The expected texts below were
// produced by the POC's own code (New-FoundationWorkspace.ps1 + Add-AssetPublishItem, pwsh 7) on the csproj that
// `dotnet new kentico-xperience-mvc` 31.8.4 scaffolds.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import { addAssetPublishItem, addManagementApiReference, parseXml, serializeXml } from '../../src/workspace/csproj.ts';

let root: string;
before(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'kfb-csproj-'));
});
after(async () => {
  await rm(root, { recursive: true, force: true });
});

const lines = (...text: string[]) => text.join('\r\n');

const SCAFFOLDED = lines(
  '<Project Sdk="Microsoft.NET.Sdk.Web">',
  '  <PropertyGroup>',
  '    <TargetFramework Condition="\'$(TargetFramework)\' == \'\'">net10.0</TargetFramework>',
  '  </PropertyGroup>',
  '  <ItemGroup>',
  '    <PackageReference Include="kentico.xperience.admin" />',
  '    <PackageReference Include="kentico.xperience.azurestorage" />',
  '    <PackageReference Include="kentico.xperience.imageprocessing" />',
  '    <PackageReference Include="kentico.xperience.webapp" />',
  '  </ItemGroup>',
  '</Project>',
);

const POC_OUTPUT = lines(
  '<Project Sdk="Microsoft.NET.Sdk.Web">',
  '  <PropertyGroup>',
  '    <TargetFramework Condition="\'$(TargetFramework)\' == \'\'">net10.0</TargetFramework>',
  '  </PropertyGroup>',
  '  <ItemGroup>',
  '    <PackageReference Include="kentico.xperience.admin" />',
  '    <PackageReference Include="kentico.xperience.azurestorage" />',
  '    <PackageReference Include="kentico.xperience.imageprocessing" />',
  '    <PackageReference Include="kentico.xperience.webapp" />',
  '    <PackageReference Include="Kentico.Xperience.ManagementApi" />',
  '  </ItemGroup>',
  '  <ItemGroup>',
  '    <None Include="assets/contentitems/**" CopyToPublishDirectory="PreserveNewest" Link="assets/contentitems/%(RecursiveDir)%(Filename)%(Extension)" />',
  '  </ItemGroup>',
  '</Project>',
);

test('the two step-01 edits reproduce the POC project file, and neither repeats', { skip: process.platform !== 'win32' ? 'the expected text has Windows line ends' : false }, () => {
  const file = path.join(root, 'Demo.Web.csproj');
  writeFileSync(file, SCAFFOLDED + '\r\n');
  assert.equal(addManagementApiReference(file), true);
  assert.equal(addAssetPublishItem(file), true);
  assert.equal(readFileSync(file, 'utf8'), POC_OUTPUT);
  assert.equal(addManagementApiReference(file), false);
  assert.equal(addAssetPublishItem(file), false);
});

test('serializeXml follows XmlDocument.Save: escaping, empty elements, mixed content, BOM with an encoding', () => {
  // pwsh: ([xml]'<?xml ...?>...').Save($path) on this input wrote exactly the expected text.
  const source = '<?xml version="1.0" encoding="utf-8"?>\n<!-- top -->\n<Project a="x &gt; y &amp; &apos;q&apos; &quot;z&quot;">\n\t<!-- inner -->\n<A>t &gt; u &amp; &quot;v&quot;</A><B></B><C   x="1"/>\n<D><E/>text</D></Project>\n';
  const expected = '﻿' + [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<!-- top -->',
    '<Project a="x &gt; y &amp; \'q\' &quot;z&quot;">',
    '  <!-- inner -->',
    '  <A>t &gt; u &amp; "v"</A>',
    '  <B>',
    '  </B>',
    '  <C x="1" />',
    '  <D>',
    '    <E />text</D>',
    '</Project>',
  ].join('\n');
  assert.equal(serializeXml(parseXml(source), '\n'), expected);
});

test('parseXml refuses malformed input', () => {
  assert.throws(() => parseXml('<a><b></a>'), /Unexpected <\/a>/);
  assert.throws(() => parseXml('<a>'), /Unclosed <a>/);
});
