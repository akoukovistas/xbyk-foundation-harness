import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';

import { runGate } from '../lib/gate.mjs';
import { checks, GATE } from '../static.mjs';
import { workspace, spec, writeSpec, argv, edit, writeText, evidenceOf } from './helpers/fixture.mjs';

async function run(workspaceDir, specValue, extra = []) {
  const specPath = await writeSpec(specValue);
  return runGate({ gate: GATE, checks, argv: argv(specPath, workspaceDir, extra) });
}

test('the fixture workspace is clean', async () => {
  const dir = await workspace();
  const { result, exitCode } = await run(dir, await spec());
  assert.deepEqual(result.findings, [], evidenceOf(result));
  assert.equal(exitCode, 0);
});

test('a real secret in a committed appsettings file is a blocker with the acceptance id', async () => {
  const dir = await workspace();
  await edit(path.join(dir, 'Acme.Web', 'appsettings.json'), (text) =>
    text.replace('"${MANAGEMENT_API_SECRET}"', '"9f2c41ab7e6d4a1d8c33be07f5a91c62"'),
  );
  const { result, exitCode } = await run(dir, await spec(), ['--only', 'appsettings-secrets']);
  assert.equal(exitCode, 1);
  assert.equal(result.findings[0].requirement, 'A-02-12');
  assert.match(result.findings[0].evidence, /ManagementApi:Secret/);
});

test('appsettings.Development.json is not scanned — step 01 gitignores it', async () => {
  const dir = await workspace();
  await writeText(path.join(dir, 'Acme.Web', 'appsettings.Development.json'), JSON.stringify({ ManagementApi: { Secret: '9f2c41ab7e6d4a1d8c33be07f5a91c62' } }));
  const { result } = await run(dir, await spec(), ['--only', 'appsettings-secrets']);
  assert.deepEqual(result.findings, []);
});

test('dotnet run --urls anywhere in the workspace is a blocker', async () => {
  const dir = await workspace();
  await writeText(path.join(dir, 'tools', 'Start-Site.ps1'), 'dotnet run --project Acme.Web --urls "http://localhost:5099"\n');
  const { result, exitCode } = await run(dir, await spec(), ['--only', 'dotnet-run-urls']);
  assert.equal(exitCode, 1);
  assert.match(result.findings[0].evidence, /Option 'urls' is unknown/);
});

test('an HTTP origin without UseSSL = false is a blocker', async () => {
  const dir = await workspace();
  await edit(path.join(dir, 'Acme.Web', 'Program.cs'), (text) => text.replace(/.*UseSSL.*\n/, ''));
  const { result, exitCode } = await run(dir, await spec(), ['--only', 'use-ssl']);
  assert.equal(exitCode, 1);
  assert.match(result.findings[0].evidence, /Page builder discovery request failed/);
});

test('an HTTPS origin with UseSSL = false is only a warning', async () => {
  const dir = await workspace();
  const specValue = await spec();
  specValue.channels[0].origin = 'https://localhost:5099';
  const { result, exitCode } = await run(dir, specValue, ['--only', 'use-ssl']);
  assert.equal(exitCode, 0);
  assert.equal(result.findings[0].severity, 'minor');
});

test('the Lucene package without AddKenticoLucene is a blocker', async () => {
  const dir = await workspace();
  await writeText(path.join(dir, 'Directory.Packages.props'), '<Project><ItemGroup><PackageVersion Include="Kentico.Xperience.Lucene" Version="15.0.5" /></ItemGroup></Project>\n');
  await writeText(path.join(dir, 'Acme.Web', 'Acme.Web.csproj'), '<Project Sdk="Microsoft.NET.Sdk.Web"><ItemGroup><PackageReference Include="Kentico.Xperience.Lucene" /></ItemGroup></Project>\n');
  const { result, exitCode } = await run(dir, await spec(), ['--only', 'lucene-registration']);
  assert.equal(exitCode, 1);
  assert.match(result.findings[0].evidence, /LuceneModuleInstaller/);
});

test('a central Lucene version pin without a PackageReference is not a reference', async () => {
  // Step 01 pins Kentico.Xperience.Lucene in Directory.Packages.props for stage 05; nothing references it yet.
  const dir = await workspace();
  await writeText(path.join(dir, 'Directory.Packages.props'), '<Project><ItemGroup>\n<!-- Referencing Kentico.Xperience.Lucene without AddKenticoLucene breaks boot -->\n<PackageVersion Include="Kentico.Xperience.Lucene" Version="15.0.5" /></ItemGroup></Project>\n');
  const { result, exitCode } = await run(dir, await spec(), ['--only', 'lucene-registration']);
  assert.equal(exitCode, 0);
  assert.equal(result.findings.length, 0);
});

test('two analyzers without SetAnalyzerLuceneVersion is a blocker', async () => {
  const dir = await workspace();
  await writeText(
    path.join(dir, 'Acme.Web', 'Search', 'SearchStartupExtensions.cs'),
    `public static class SearchStartupExtensions
{
    public static void AddSearch(IServiceCollection services)
    {
        services.AddKenticoLucene(lucene =>
        {
            lucene.RegisterAnalyzer<EnglishAnalyzer>("English");
            lucene.RegisterAnalyzer<CzechAnalyzer>("Czech");
        });
    }
}
`,
  );
  const { result, exitCode } = await run(dir, await spec(), ['--only', 'analyzer-version']);
  assert.equal(exitCode, 1);
  assert.match(result.findings[0].evidence, /LUCENE_30/);
});

test('GetIndex in a provisioner is a blocker', async () => {
  const dir = await workspace();
  await writeText(
    path.join(dir, 'Acme.Web', 'Search', 'SearchIndexProvisioner.cs'),
    `public sealed class SearchIndexProvisioner
{
    public void Ensure()
    {
        if (indexManager.GetIndex(definition.IndexName) is not null) { return; }
        indexManager.AddIndex(model);
    }
}
`,
  );
  const { result, exitCode } = await run(dir, await spec(), ['--only', 'index-getindex']);
  assert.equal(exitCode, 1);
  assert.match(result.findings[0].evidence, /caches a miss|cache dependency|GetExistingIndexNames/);
});

test('a CDN script tag is a blocker, and the design mirror is not scanned', async () => {
  const dir = await workspace();
  await writeText(path.join(dir, 'Acme.Web', 'Views', 'Shared', '_Layout.cshtml'), '<script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>\n');
  await writeText(path.join(dir, 'build_resources', 'html_design', 'design', 'cdn.html'), '<script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>\n');
  const { result, exitCode } = await run(dir, await spec(), ['--only', 'cdn-script']);
  assert.equal(exitCode, 1);
  assert.match(result.findings[0].evidence, /_Layout\.cshtml/);
  assert.ok(!/build_resources/.test(result.findings[0].evidence));
});

test('a codegen call missing --skip-confirmation is a warning', async () => {
  const dir = await workspace();
  await writeText(path.join(dir, 'scripts', 'regen-models.ps1'), 'dotnet run --no-build -- --kxp-codegen --type "PageContentTypes"\n');
  const { result, exitCode } = await run(dir, await spec(), ['--only', 'codegen-switches']);
  assert.equal(exitCode, 0);
  assert.equal(result.findings[0].severity, 'minor');
  assert.match(result.findings[0].evidence, /--skip-confirmation/);
});

test('a class library registering resources without AssemblyDiscoverable is a blocker', async () => {
  const dir = await workspace();
  await writeText(
    path.join(dir, 'Acme.Admin', 'Localization', 'Resources', 'AcmeServer.cs'),
    '[assembly: RegisterLocalizationResource(typeof(AcmeServer), LocalizationTarget.Server, "en-US")]\n',
  );
  const { result, exitCode } = await run(dir, await spec(), ['--only', 'assembly-discoverable']);
  assert.equal(exitCode, 1);
  assert.match(result.findings[0].evidence, /Acme\.Admin/);

  await writeText(path.join(dir, 'Acme.Admin', 'AssemblyAttributes.cs'), 'using CMS;\n\n[assembly: AssemblyDiscoverable]\n');
  const second = await run(dir, await spec(), ['--only', 'assembly-discoverable']);
  assert.deepEqual(second.result.findings, []);
});

test('--minor turns every blocker into a warning and the gate passes', async () => {
  const dir = await workspace();
  await writeText(path.join(dir, 'tools', 'Start-Site.ps1'), 'dotnet run --urls "http://localhost:5099"\n');
  const { result, exitCode } = await run(dir, await spec(), ['--only', 'dotnet-run-urls', '--minor']);
  assert.equal(exitCode, 0);
  assert.equal(result.passed, true);
  assert.equal(result.findings[0].severity, 'minor');
});
