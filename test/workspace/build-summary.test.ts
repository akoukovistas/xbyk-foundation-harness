// The build summary admin app: its data from a run, the solution and project edits, and an install that never leaves
// the workspace broken.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

import type { RunNativeResult } from '../../src/core/proc.ts';
import {
  addProjectReference, addSolutionProject, buildSummaryData, installBuildSummary, stageTitle, SUMMARY_TEMPLATES,
} from '../../src/workspace/build-summary.ts';

const dirs: string[] = [];
after(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});
const temp = async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'kfb-summary-'));
  dirs.push(dir);
  return dir;
};

const route = (routeKey: string, pathName: string, sourceUrl: string) => ({
  routeKey, pageType: 'Acme.Page', template: 'Acme.Templates.Inner', variants: { 'en-US': { path: pathName, title: routeKey, sourceUrl } },
});
const RESULT = {
  runId: 'r1', projectName: 'Acme', brand: 'Acme Ltd', finalOutcome: 'pass', finishedAtUtc: '2026-12-01T10:00:00Z', harnessCommit: 'abc1234',
  budget: { spentUsd: 133.34, capUsd: 1200 }, environment: { xperience: '31.11.0' },
  stages: [
    { id: '02-brochure_site', outcome: 'green', earlier: true, fixAttempts: 0, costUsd: 75.14, stageSeconds: 600, tag: 'stage-02-green',
      gateResults: [{ gate: 'build', passed: true }, { gate: 'smoke', passed: true, minor: true }] },
    { id: '06-admin_localization', outcome: 'skipped', reason: 'no administration language' },
    { id: '07-forms', outcome: 'green', fixAttempts: 1, costUsd: 30.25, stageSeconds: 300 },
  ],
};
const SPECS = {
  '02-brochure_site': { sourceUrl: 'https://example.com', routes: [route('home', '/', 'https://example.com/'), route('about', '/about', 'https://example.com/about.html')] },
  // A later stage's spec repeats the routes it inherits.
  '07-forms': { routes: [route('about', '/about', 'https://example.com/about.html'), route('contact', '/contact', 'https://example.com/contact.html')] },
  '06-admin_localization': { routes: [route('ignored', '/ignored', 'https://example.com/x')] },
};
const SCOPE = { primaryLanguage: 'en-US', languages: [], secondChannel: 'none', adminLanguage: null };

describe('buildSummaryData', () => {
  const data = buildSummaryData({ result: RESULT, specs: SPECS, scope: SCOPE, report: '# Build report' });

  it('carries the run: outcome, cost of the whole run, version and every stage with its checks', () => {
    assert.deepEqual([data.project, data.brand, data.outcome, data.costUsd, data.capUsd, data.xperienceVersion, data.sourceUrl],
      ['Acme', 'Acme Ltd', 'pass', 133.34, 1200, '31.11.0', 'https://example.com']);
    assert.deepEqual(data.stages.map((s) => [s.id, s.title, s.outcome, s.earlier, s.reason]), [
      ['02-brochure_site', 'Brochure site', 'green', true, null],
      ['06-admin_localization', 'Admin localization', 'skipped', false, 'no administration language'],
      ['07-forms', 'Forms', 'green', false, null],
    ]);
    assert.deepEqual(data.stages[0].gates, [{ gate: 'build', passed: true, advisory: false }, { gate: 'smoke', passed: true, advisory: true }]);
    assert.equal(data.minutes, 15);
  });

  it('lists each source page once, under the first green stage that brought it, and none from stages that did not run', () => {
    assert.deepEqual(data.routes.map((r) => [r.stageId, r.path, r.sourceUrl]), [
      ['02-brochure_site', '/', 'https://example.com/'],
      ['02-brochure_site', '/about', 'https://example.com/about.html'],
      ['07-forms', '/contact', 'https://example.com/contact.html'],
    ]);
  });

  it('titles a stage from its id', () => {
    assert.equal(stageTitle('04-multi_channel'), 'Multi channel');
  });
});

describe('the solution and project edits', () => {
  it('adds the project to a .slnx once, keeping its line endings', () => {
    const slnx = '<Solution>\r\n  <Project Path="Acme.Web/Acme.Web.csproj" />\r\n</Solution>\r\n';
    const added = addSolutionProject(slnx, 'Acme.BuildSummary/Acme.BuildSummary.csproj');
    assert.equal(added, '<Solution>\r\n  <Project Path="Acme.Web/Acme.Web.csproj" />\r\n  <Project Path="Acme.BuildSummary/Acme.BuildSummary.csproj" />\r\n</Solution>\r\n');
    assert.equal(addSolutionProject(added, 'Acme.BuildSummary/Acme.BuildSummary.csproj'), added);
  });

  it('adds a ProjectReference to the web project once', () => {
    const csproj = '<Project Sdk="Microsoft.NET.Sdk.Web">\n  <ItemGroup>\n    <PackageReference Include="kentico.xperience.admin" />\n  </ItemGroup>\n</Project>\n';
    const added = addProjectReference(csproj, path.join('..', 'Acme.BuildSummary', 'Acme.BuildSummary.csproj'));
    assert.match(added, /<ProjectReference Include="\.\.\\Acme\.BuildSummary\\Acme\.BuildSummary\.csproj" \/>\n  <\/ItemGroup>\n<\/Project>\n$/);
    assert.equal(addProjectReference(added, path.join('..', 'Acme.BuildSummary', 'Acme.BuildSummary.csproj')), added);
  });
});

describe('installBuildSummary', () => {
  const ok = (stdout = ''): RunNativeResult => ({ exitCode: 0, stdout, stderr: '', logPath: '', command: '', timedOut: false, seconds: 0 });

  async function workspace() {
    const dir = await temp();
    await mkdir(path.join(dir, 'Acme.Web'), { recursive: true });
    await writeFile(path.join(dir, 'workspace-info.json'), JSON.stringify({ projectName: 'Acme', xperienceVersion: '31.11.0', projectPath: 'Acme.Web', solutionPath: 'Acme.slnx' }));
    await writeFile(path.join(dir, 'Acme.slnx'), '<Solution>\n  <Project Path="Acme.Web/Acme.Web.csproj" />\n</Solution>\n');
    await writeFile(path.join(dir, 'Acme.Web', 'Acme.Web.csproj'), '<Project Sdk="Microsoft.NET.Sdk.Web">\n  <PropertyGroup>\n    <TargetFramework>net10.0</TargetFramework>\n  </PropertyGroup>\n</Project>\n');
    return { dir };
  }

  /** Fills the cache the way a first npm build would, so the install takes it. */
  async function primeCache(cache: string) {
    const calls: string[] = [];
    await installBuildSummary({
      workspacePath: (await workspace()).dir, data: buildSummaryData({ result: RESULT, specs: SPECS, scope: SCOPE, report: null }),
      logDirectory: await temp(), cacheDir: cache,
      run: async (command, args, options) => {
        calls.push(`${command} ${args.join(' ')}`);
        if (command === 'npm' && args[0] === 'run') {
          await mkdir(path.join(options.cwd, 'dist'), { recursive: true });
          await writeFile(path.join(options.cwd, 'dist', 'entry.kxh.js'), '// bundle');
        }
        return ok(command === 'git' && args[0] === 'diff' ? '' : '');
      },
    });
    return calls;
  }

  it('builds the client bundle once per Xperience version, renders the project, wires it in, builds and commits', async () => {
    const cache = await temp();
    const first = await primeCache(cache);
    assert.deepEqual(first.filter((c) => c.startsWith('npm')), ['npm install --no-audit --no-fund', 'npm run build']);

    const { dir } = await workspace();
    const calls: string[] = [];
    const result = await installBuildSummary({
      workspacePath: dir, data: buildSummaryData({ result: RESULT, specs: SPECS, scope: SCOPE, report: null }), logDirectory: await temp(), cacheDir: cache,
      run: async (command, args) => {
        calls.push(`${command} ${args.join(' ')}`);
        return command === 'git' && args[0] === 'diff' ? { ...ok(), exitCode: 1 } : ok(command === 'git' && args[0] === 'rev-parse' ? 'c0ffee\n' : '');
      },
    });
    assert.deepEqual(result, { installed: true, projectPath: path.join(dir, 'Acme.BuildSummary'), commit: 'c0ffee' });
    assert.equal(calls.filter((c) => c.startsWith('npm')).length, 0, 'the cached bundle is reused');
    assert.ok(calls.includes('dotnet build Acme.slnx'));
    assert.ok(calls.includes('git commit -q -m Build summary for run r1'));

    const project = path.join(dir, 'Acme.BuildSummary');
    assert.deepEqual((await readdir(path.join(project, 'Client', 'dist'))), ['entry.kxh.js']);
    const page = await readFile(path.join(project, 'BuildSummaryPage.cs'), 'utf8');
    assert.match(page, /namespace Acme\.BuildSummary;/);
    assert.match(await readFile(path.join(project, 'Acme.BuildSummary.csproj'), 'utf8'), /<TargetFramework[^>]*>net10\.0</);
    assert.match(await readFile(path.join(project, 'Client', 'package.json'), 'utf8'), /"@kentico\/xperience-admin-base": "31\.11\.0"/);
    assert.equal(JSON.parse(await readFile(path.join(project, 'build-summary.json'), 'utf8')).runId, 'r1');
    assert.match(await readFile(path.join(dir, 'Acme.slnx'), 'utf8'), /Acme\.BuildSummary\/Acme\.BuildSummary\.csproj/);
    assert.match(await readFile(path.join(dir, 'Acme.Web', 'Acme.Web.csproj'), 'utf8'), /<ProjectReference Include="\.\.\\Acme\.BuildSummary\\Acme\.BuildSummary\.csproj" \/>/);
  });

  it('takes everything out again when the solution does not build with it, and commits nothing', async () => {
    const cache = await temp();
    await primeCache(cache);
    const { dir } = await workspace();
    const slnx = await readFile(path.join(dir, 'Acme.slnx'), 'utf8');
    const csproj = await readFile(path.join(dir, 'Acme.Web', 'Acme.Web.csproj'), 'utf8');
    const calls: string[] = [];
    const result = await installBuildSummary({
      workspacePath: dir, data: buildSummaryData({ result: RESULT, specs: SPECS, scope: SCOPE, report: null }), logDirectory: await temp(), cacheDir: cache,
      run: async (command, args) => (calls.push(`${command} ${args.join(' ')}`), command === 'dotnet' ? { ...ok(), exitCode: 1 } : ok()),
    });
    assert.equal(result.installed, false);
    assert.match(result.skipped ?? '', /did not build with it, so it was taken out again/);
    assert.equal(existsSync(path.join(dir, 'Acme.BuildSummary')), false);
    assert.equal(await readFile(path.join(dir, 'Acme.slnx'), 'utf8'), slnx);
    assert.equal(await readFile(path.join(dir, 'Acme.Web', 'Acme.Web.csproj'), 'utf8'), csproj);
    assert.equal(calls.some((c) => c.startsWith('git commit')), false);
  });

  it('adds nothing when the client bundle cannot be built', async () => {
    const { dir } = await workspace();
    const result = await installBuildSummary({
      workspacePath: dir, data: buildSummaryData({ result: RESULT, specs: SPECS, scope: SCOPE, report: null }), logDirectory: await temp(), cacheDir: await temp(),
      run: async (command) => (command === 'npm' ? { ...ok(), exitCode: 1 } : ok()),
    });
    assert.equal(result.installed, false);
    assert.match(result.skipped ?? '', /admin client bundle could not be built/);
    assert.equal(existsSync(path.join(dir, 'Acme.BuildSummary')), false);
  });

  it('fills every placeholder its templates use', async () => {
    const values = new Set(['PROJECT_NAME', 'XPERIENCE_VERSION', 'TARGET_FRAMEWORK']);
    for (const file of ['BuildSummary.csproj.template', 'BuildSummaryModule.cs.template', 'BuildSummaryPage.cs.template', 'BuildSummaryInventory.cs.template', 'README.md.template', path.join('Client', 'package.json.template')]) {
      for (const [, name] of (await readFile(path.join(SUMMARY_TEMPLATES, file), 'utf8')).matchAll(/\{\{(\w+)\}\}/g)) assert.ok(values.has(name), `${file} uses {{${name}}}`);
    }
  });
});
