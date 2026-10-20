// Step 01's pure parts, and its refusal to go on when dbmanager did not import the licence (POC issue #2), with fake
// dotnet, git and claude on PATH. The whole of step 01 runs for real in test/integration.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import { getJournalEvents } from '../../src/core/journal.ts';
import { newWorkspaceSecret } from '../../src/workspace/secrets.ts';
import {
  copyTemplateFile,
  cultureInfo,
  dbManagerArguments,
  LICENSE_IMPORTED_LINE,
  licenseImported,
  localTimestamp,
  provisionWorkspace,
  repairAppSettingsJson,
} from '../../src/workspace/provision.ts';
import type { ProvisionOptions } from '../../src/pipeline/contracts.ts';
import { createFakeTools, useFakePath, type FakeTools } from './fake-tools.ts';

let root: string;
let fake: FakeTools;
let restorePath: () => void;

before(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'kfb-provision-'));
  fake = createFakeTools(path.join(root, 'bin'), ['dotnet', 'claude']);
  restorePath = useFakePath(fake);
});
after(async () => {
  restorePath();
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

test('dbmanager gets the administrator password in the --admin-password= form (D-01)', () => {
  const args = dbManagerArguments({ serverArguments: ['-s', '(localdb)\\MSSQLLocalDB'], databaseName: 'Xbyk.Demo.1', adminPassword: '-vX9!', hashStringSalt: 'salt', licenseFile: 'C:\\l.txt' });
  assert.deepEqual(args, ['-s', '(localdb)\\MSSQLLocalDB', '-d', 'Xbyk.Demo.1', '--admin-password=-vX9!', '--hash-string-salt', 'salt', '--license-file', 'C:\\l.txt']);
  assert.ok(!args.includes('-a'));
  // And the generated password never starts with '-' in the first place.
  for (let index = 0; index < 200; index++) assert.ok(!newWorkspaceSecret().AdminPassword.startsWith('-'));
});

test('the licence import is read from dbmanager output', () => {
  assert.equal(licenseImported(`Importing license from given file.\r\n${LICENSE_IMPORTED_LINE}\r\nUpdating application settings...\r\n`), true);
  assert.equal(licenseImported('Creating empty database...\nEmpty database created.\nInstalling template data...\n'), false);
});

test('repairAppSettingsJson fixes the template\'s unescaped backslash and leaves valid JSON alone', () => {
  const file = path.join(root, 'appsettings.json');
  writeFileSync(file, '{\n  "ConnectionStrings": { "CMSConnectionString": "Data Source=(localdb)\\MSSQLLocalDB;" }\n}');
  assert.equal(repairAppSettingsJson(file), true);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).ConnectionStrings.CMSConnectionString, 'Data Source=(localdb)\\MSSQLLocalDB;');
  assert.equal(repairAppSettingsJson(file), false);
});

test('copyTemplateFile writes the rendered text plus a newline, as Set-Content did', async () => {
  const template = path.join(root, 't.template');
  writeFileSync(template, 'Hello {{NAME}}\n');
  const out = path.join(root, 'nested', 'out.txt');
  await copyTemplateFile(template, out, { NAME: 'Demo' });
  assert.equal(readFileSync(out, 'utf8'), `Hello Demo\n${process.platform === 'win32' ? '\r\n' : '\n'}`);
  writeFileSync(template, '{{MISSING}}');
  await assert.rejects(copyTemplateFile(template, out), /Unreplaced placeholders/);
});

test('cultureInfo matches .NET for the cultures the runs use', () => {
  assert.deepEqual(cultureInfo('en-US'), { twoLetter: 'en', englishName: 'English (United States)' });
  assert.deepEqual(cultureInfo('cs-CZ'), { twoLetter: 'cs', englishName: 'Czech (Czechia)' });
  assert.deepEqual(cultureInfo('de'), { twoLetter: 'de', englishName: 'German' });
});

test('localTimestamp is yyyyMMdd-HHmmss in local time', () => {
  assert.equal(localTimestamp(new Date(2026, 9, 20, 9, 5, 7)), '20261020-090507');
});

function baseOptions(overrides: Partial<ProvisionOptions> = {}): ProvisionOptions {
  const license = path.join(root, 'license.txt');
  writeFileSync(license, 'not-a-real-licence-but-long-enough-to-scan-0123456789');
  return {
    projectName: 'Demo',
    brand: 'Demo',
    workspaceRoot: path.join(root, 'workspaces'),
    runDir: path.join(root, 'run'),
    licenseFile: license,
    // A server target, so no sqllocaldb is needed; its password must never reach a log.
    sqlServer: 'Server=localhost;User ID=sa;Password=-Sql!Secret-42',
    xperienceVersion: '31.8.4',
    primaryLanguage: 'en-US',
    useHttps: false,
    includeAspire: false,
    skipNpmInstall: true,
    dryRun: true,
    ...overrides,
  };
}

test('refuses to continue when dbmanager did not import the licence, and keeps secrets out of its logs', async () => {
  fake.set('dotnet', [
    { match: 'new uninstall', stdout: 'Kentico.Xperience.Templates\n   Version: 31.8.4\n' },
    {
      match: 'new kentico-xperience-mvc',
      exit: 104,
      files: {
        'Demo.Web/Demo.Web.csproj': '<Project Sdk="Microsoft.NET.Sdk.Web">\r\n  <ItemGroup>\r\n    <PackageReference Include="kentico.xperience.webapp" />\r\n  </ItemGroup>\r\n</Project>',
        'Demo.Web/appsettings.json': '{ "CMSHashStringSalt": "x", "ConnectionStrings": { "CMSConnectionString": "x" } }',
        'Demo.Web/Directory.Packages.props': '<Project />',
      },
    },
    { match: 'tool restore', stdout: 'Restore was successful.\n' },
    { match: 'kentico-xperience-dbmanager', stdout: 'Creating empty database...\nEmpty database created.\nInstalling template data...\n' },
  ]);
  const options = baseOptions();
  await assert.rejects(provisionWorkspace(options), /did not import the licence \(no "The license key was successfully imported\." line in its output\)/);

  const [workspace] = readdirSync(options.workspaceRoot);
  assert.match(workspace, /^demo-\d{8}-\d{6}$/);
  const harness = path.join(options.workspaceRoot, workspace, '.harness');
  const dbmanagerCall = fake.calls('dotnet').find((call) => call.args.includes('kentico-xperience-dbmanager'))!;
  const password = dbmanagerCall.args.find((arg) => arg.startsWith('--admin-password='))!.slice('--admin-password='.length);
  assert.ok(password.length >= 16 && !password.startsWith('-'));
  assert.deepEqual(dbmanagerCall.args.slice(0, 7), ['kentico-xperience-dbmanager', '--', '-s', 'localhost', '-u', 'sa', '--password=-Sql!Secret-42']);
  for (const log of readdirSync(harness).filter((name) => name.endsWith('.log'))) {
    const text = readFileSync(path.join(harness, log), 'utf8');
    assert.ok(!text.includes(password), `${log} carries the admin password`);
    assert.ok(!text.includes('-Sql!Secret-42'), `${log} carries the SQL password`);
  }
  assert.match(readFileSync(path.join(harness, 'dbmanager.log'), 'utf8'), /--admin-password=\*\*\*/);
  assert.equal(existsSync(path.join(options.workspaceRoot, workspace, 'Demo.Web', 'Directory.Packages.props')), false);
  assert.deepEqual(getJournalEvents(options.runDir), []);
});

test('refuses bad names, a missing licence and a bracketed workspace root before touching anything', async () => {
  await assert.rejects(provisionWorkspace(baseOptions({ projectName: '9lives' })), /ProjectName/);
  await assert.rejects(provisionWorkspace(baseOptions({ prefix: 'has space' })), /Prefix/);
  await assert.rejects(provisionWorkspace(baseOptions({ licenseFile: path.join(root, 'none.txt') })), /License file not found/);
  await assert.rejects(provisionWorkspace(baseOptions({ workspaceRoot: path.join(root, '[x]') })), /square brackets/);
  await assert.rejects(provisionWorkspace(baseOptions({ sqlServer: 'container' })), /not implemented yet/);
});
