// The deterministic parts of kfb ingest run (src/ingest/runtime/): the working copy, feeds, MSBuild errors, the
// drop-or-remove remedies, configuration stand-ins, the KX13 database settings and their revert, the frontend plan
// and the repair prompt. Starting a real site needs .NET and a database: largesite.example was the end-to-end check.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { resolveSqlTarget } from '../../src/platform/sql/index.ts';
import { isolateFeeds, nugetSources, parseDotnetErrors, unresolvedPackages } from '../../src/ingest/runtime/dotnet.ts';
import { planFrontend } from '../../src/ingest/runtime/frontend.ts';
import { prepareKenticoDatabase, requiredJsonFiles, revertDatabase, standInConfigFiles } from '../../src/ingest/runtime/kentico.ts';
import { applyDrop, planDrop, removePackages } from '../../src/ingest/runtime/remedies.ts';
import { repairPrompt } from '../../src/ingest/runtime/repair.ts';
import { createWorkCopy, projectClosure } from '../../src/ingest/runtime/workcopy.ts';

async function tree(t: { after: (fn: () => Promise<void>) => void }, files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'kfb-runtime-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const [file, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(dir, file)), { recursive: true });
    await writeFile(path.join(dir, file), text, 'utf8');
  }
  return dir;
}

// A site that wires a CRM project in and calls a payment SDK from a feed it cannot reach.
const SOLUTION: Record<string, string> = {
  'Site/Site.csproj': '<Project Sdk="Microsoft.NET.Sdk.Web">\n  <ItemGroup>\n    <ProjectReference Include="..\\Crm\\Crm.csproj" />\n    <ProjectReference Include="..\\Widgets\\Widgets.csproj" />\n  </ItemGroup>\n</Project>\n',
  'Site/Startup.cs': 'using Acme.Crm;\nusing Acme.Widgets;\n\nnamespace Acme.Site\n{\n    public class Startup\n    {\n        void Configure(ContainerBuilder builder)\n        {\n            builder.RegisterModule<CrmModule>();\n            builder.RegisterModule<WidgetsModule>();\n        }\n    }\n}\n',
  'Site/Program.cs': 'config.AddJsonFile("secrets.json", false).AddJsonFile("appsettings.json", optional: false).AddJsonFile($"appsettings.{env}.json", optional: true);\n',
  'Site/Views/_ViewImports.cshtml': '@using Acme.Crm\n@using Acme.Widgets\n',
  'Crm/Crm.csproj': '<Project Sdk="Microsoft.NET.Sdk">\n  <ItemGroup>\n    <PackageReference Include="Vendor.Private.Crm" Version="5.0.0" />\n  </ItemGroup>\n</Project>\n',
  'Crm/CrmModule.cs': 'namespace Acme.Crm\n{\n    public class CrmModule : Module { }\n    public class ContactSync { }\n}\n',
  'Widgets/Widgets.csproj': '<Project Sdk="Microsoft.NET.Sdk">\n  <ItemGroup>\n    <PackageReference Include="Vendor.Private.Payments" Version="2.0.3" />\n    <PackageReference Include="Newtonsoft.Json" Version="13.0.3" />\n  </ItemGroup>\n</Project>\n',
  'Widgets/WidgetsModule.cs': 'namespace Acme.Widgets\n{\n    public class WidgetsModule : Module { }\n}\n',
  'Widgets/CallToAction.cs': 'using Vendor.Private.Payments;\nnamespace Acme.Widgets\n{\n    public class CallToAction { string Link() => PaymentHelper.GetLink(); }\n}\n',
  'Unrelated/Unrelated.csproj': '<Project />\n',
  'nuget.config': '<configuration><packageSources><add key="nuget.org" value="https://api.nuget.org/v3/index.json" /><add key="Private" value="https://pkgs.example.test/feed/index.json" /></packageSources></configuration>',
};

describe('kfb ingest run: the deterministic recipe', () => {
  it('copies the web project\'s closure only, and commits it as a baseline', async (t) => {
    const source = await tree(t, SOLUTION);
    assert.deepEqual(projectClosure(source, 'Site/Site.csproj'), ['Site/Site.csproj', 'Crm/Crm.csproj', 'Widgets/Widgets.csproj']);
    const work = path.join(source, '..', `${path.basename(source)}-work`);
    t.after(() => rm(work, { recursive: true, force: true }));
    const copy = await createWorkCopy(source, 'Site/Site.csproj', work, source);
    assert.match(copy.baseline, /^[0-9a-f]{40}$/);
    assert.equal(existsSync(path.join(work, 'Unrelated')), false);
    assert.equal(existsSync(path.join(work, 'nuget.config')), true);
  });

  it('keeps only the feeds that answer, clearing this machine\'s own', async (t) => {
    const dir = await tree(t, { 'nuget.config': SOLUTION['nuget.config'] });
    assert.deepEqual(nugetSources(SOLUTION['nuget.config']).map((s) => s.name), ['nuget.org', 'Private']);
    const fetcher = (async (url: string) => new Response('{}', { status: String(url).includes('example.test') ? 401 : 200 })) as typeof fetch;
    const probes = await isolateFeeds(dir, fetcher);
    assert.deepEqual(probes.map((p) => [p.name, p.reachable, p.status]), [['nuget.org', true, 'HTTP 200'], ['Private', false, 'HTTP 401']]);
    const written = await readFile(path.join(dir, 'nuget.config'), 'utf8');
    assert.match(written, /<clear \/>/);
    assert.equal(written.includes('example.test'), false);
  });

  it('reads MSBuild errors once each, with file, line and project', () => {
    const dir = 'C:\\w';
    const output = [
      'C:\\w\\Crm\\Crm.csproj : error NU1101: Unable to find package Vendor.Private.Crm. No packages exist with this id in source(s): nuget.org [C:\\w\\Site\\Site.csproj]',
      'C:\\w\\Crm\\Crm.csproj : error NU1101: Unable to find package Vendor.Private.Crm. No packages exist with this id in source(s): nuget.org [C:\\w\\Site\\Site.csproj]',
      'C:\\w\\Widgets\\CallToAction.cs(1,7): error CS0246: The type or namespace name \'Vendor\' could not be found [C:\\w\\Widgets\\Widgets.csproj]',
    ].join('\n');
    const errors = parseDotnetErrors(output, process.platform === 'win32' ? dir : dir);
    assert.equal(errors.length, 2);
    if (process.platform === 'win32') {
      assert.deepEqual(errors[1], { code: 'CS0246', message: 'The type or namespace name \'Vendor\' could not be found', file: 'Widgets/CallToAction.cs', line: 1, project: 'Widgets/Widgets.csproj' });
      assert.deepEqual(unresolvedPackages(errors), [{ name: 'Vendor.Private.Crm', project: 'Crm/Crm.csproj' }]);
    }
  });

  it('drops a project the site only wires in, and keeps one it uses (removing its unrestorable packages instead)', async (t) => {
    const dir = await tree(t, SOLUTION);
    const closure = ['Site/Site.csproj', 'Crm/Crm.csproj', 'Widgets/Widgets.csproj'];
    const crm = await planDrop(dir, 'Crm/Crm.csproj', closure);
    assert.deepEqual(crm.blockers, []);
    assert.deepEqual(crm.edits.map((e) => [e.file, e.lines]), [['Site/Startup.cs', [0, 9]], ['Site/Views/_ViewImports.cshtml', [0]]]);
    const change = await applyDrop(dir, crm, closure);
    assert.equal(change.kind, 'project-dropped');
    const startup = await readFile(path.join(dir, 'Site/Startup.cs'), 'utf8');
    assert.equal(startup.includes('using Acme.Crm;'), false);
    assert.match(startup, /\/\/ kfb ingest: Crm is not part of the local run\.\n\s+builder\.RegisterModule<WidgetsModule>\(\);/);
    assert.equal((await readFile(path.join(dir, 'Site/Views/_ViewImports.cshtml'), 'utf8')), '@using Acme.Widgets\n');
    assert.equal((await readFile(path.join(dir, 'Site/Site.csproj'), 'utf8')).includes('Crm.csproj'), false);

    // The widgets project is used by the site beyond wiring (its module is registered, its namespace imported in views)
    // only through wiring here too - but its own code calls the payment SDK, so its package goes and the build tells.
    const widgets = await removePackages(dir, 'Widgets/Widgets.csproj', ['Vendor.Private.Payments']);
    assert.equal(widgets?.kind, 'package-removed');
    const project = await readFile(path.join(dir, 'Widgets/Widgets.csproj'), 'utf8');
    assert.equal(project.includes('Vendor.Private.Payments'), false);
    assert.match(project, /Newtonsoft\.Json/);
  });

  it('refuses to drop a project whose types the site uses', async (t) => {
    const dir = await tree(t, { ...SOLUTION, 'Site/Sync.cs': 'using Acme.Crm;\nnamespace Acme.Site { class Sync { ContactSync sync = new ContactSync(); } }\n' });
    const plan = await planDrop(dir, 'Crm/Crm.csproj', ['Site/Site.csproj', 'Crm/Crm.csproj', 'Widgets/Widgets.csproj']);
    assert.deepEqual(plan.blockers.map((b) => [b.file, b.line]), [['Site/Sync.cs', 2]]);
  });

  it('writes stand-ins only for required configuration files that are missing', async (t) => {
    const dir = await tree(t, { 'Site/Program.cs': SOLUTION['Site/Program.cs'], 'Site/appsettings.json': '{"A":1}' });
    assert.deepEqual(await requiredJsonFiles(path.join(dir, 'Site')), ['secrets.json', 'appsettings.json']);
    const changes = await standInConfigFiles(path.join(dir, 'Site'), 'Site');
    assert.deepEqual(changes.map((c) => c.target), ['Site/secrets.json']);
    assert.equal(await readFile(path.join(dir, 'Site/secrets.json'), 'utf8'), '{}\n');
    assert.equal(await readFile(path.join(dir, 'Site/appsettings.json'), 'utf8'), '{"A":1}');
  });

  it('gives KX13 a JWT key and a local presentation URL, records what they replaced, and puts it back', async () => {
    const sql: string[] = [];
    const query = async (text: string) => {
      sql.push(text);
      if (/SELECT KeyValue/.test(text)) return [{ KeyValue: '' }];
      if (/SELECT SiteName/.test(text)) return [{ SiteName: 'Acme', SitePresentationURL: 'https://acme.test' }];
      return [];
    };
    const { changes, reverts } = await prepareKenticoDatabase({ target: resolveSqlTarget('localhost'), database: 'Acme', url: 'http://localhost:5299', query });
    assert.deepEqual(changes.map((c) => c.target), ['CMSJwtTokenEncryptionKey', 'CMS_Site Acme']);
    assert.match(sql[1], /UPDATE CMS_SettingsKey SET KeyValue = N'[0-9a-f]{64}' WHERE KeyName = 'CMSJwtTokenEncryptionKey' AND SiteID IS NULL/);
    assert.match(sql[3], /UPDATE CMS_Site SET SitePresentationURL = N'http:\/\/localhost:5299' WHERE SiteName = N'Acme'/);
    const undone: string[] = [];
    await revertDatabase(resolveSqlTarget('localhost'), 'Acme', reverts, async (text) => undone.push(text));
    assert.deepEqual(undone, [
      "UPDATE CMS_Site SET SitePresentationURL = N'https://acme.test' WHERE SiteName = N'Acme'",
      "UPDATE CMS_SettingsKey SET KeyValue = N'' WHERE KeyName = N'CMSJwtTokenEncryptionKey' AND SiteID IS NULL",
    ]);
  });

  it('plans the frontend from its lockfile', async (t) => {
    const dir = await tree(t, {
      'yarn1/package.json': '{"scripts":{"build:webpack":"webpack","build":"run-s build:webpack"}}', 'yarn1/yarn.lock': '# THIS IS AN AUTOGENERATED FILE.\n# yarn lockfile v1\n',
      'npm/package.json': '{"scripts":{"build:prod":"vite build"}}', 'npm/package-lock.json': '{}',
      'none/package.json': '{"scripts":{"start":"x"}}',
    });
    const yarn = planFrontend(path.join(dir, 'yarn1'))!;
    assert.deepEqual([yarn.manager, yarn.script, yarn.install.slice(0, 4), yarn.build], ['yarn1', 'build', ['npx', '--yes', 'yarn@1.22.22', 'install'], ['npx', '--yes', 'yarn@1.22.22', 'run', 'build']]);
    const npm = planFrontend(path.join(dir, 'npm'))!;
    assert.deepEqual([npm.manager, npm.install, npm.build], ['npm', ['npm', 'ci'], ['npm', 'run', 'build:prod']]);
    assert.equal(planFrontend(path.join(dir, 'none'))!.build, null);
    assert.equal(planFrontend(path.join(dir, 'missing')), null);
  });

  it('tells the repair session the errors, what changed already, and what it must never touch', () => {
    const prompt = repairPrompt({
      webProject: 'Site/Site.csproj',
      errors: [{ code: 'CS0246', message: "The type or namespace name 'Vendor' could not be found", file: 'Widgets/CallToAction.cs', line: 1, project: null }],
      changes: ['project-dropped Crm/Crm.csproj: only wired in'],
    });
    assert.match(prompt, /dotnet build Site\/Site\.csproj/);
    assert.match(prompt, /- CS0246 Widgets\/CallToAction\.cs:1: The type or namespace name 'Vendor' could not be found/);
    assert.match(prompt, /- project-dropped Crm\/Crm\.csproj/);
    assert.match(prompt, /_IngestStubs\//);
    assert.match(prompt, /Never change what a visitor sees/);
    assert.match(prompt, /Never write a real credential/);
  });
});
