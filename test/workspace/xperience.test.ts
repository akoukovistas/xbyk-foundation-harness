// The Xperience version: the latest stable release from NuGet, the package pin rewrite, and the in-place update of an
// older workspace (POC scripts/tests/forms.Tests.ps1 @ f419bff: Update-XperiencePackagePin, Update-XperienceVersion).
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import type { RunNativeResult } from '../../src/core/proc.ts';
import {
  compareVersions, latestStableVersion, resolveLatestXperienceVersion, securityPinsFor, updateXperiencePackagePins, updateXperienceVersion,
} from '../../src/workspace/xperience.ts';

const PROPS = `<Project>
  <ItemGroup>
    <PackageVersion Include="kentico.xperience.webapp" Version="31.8.4" />
    <PackageVersion Include="kentico.xperience.admin" Version="31.8.4" />
    <PackageVersion Include="Kentico.Xperience.ManagementApi" Version="31.8.4" />
    <PackageVersion Include="Kentico.Xperience.Lucene" Version="15.0.5" />
    <PackageVersion Include="xunit" Version="2.9.3" />
  </ItemGroup>
</Project>
`;

const jsonResponse = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('the latest Xperience version', () => {
  it('compares dotted versions numerically', () => {
    assert.equal(compareVersions('31.10.1', '31.9.3'), 1);
    assert.equal(compareVersions('31.8.4', '31.10.1'), -1);
    assert.equal(compareVersions('31.10', '31.10.0'), 0);
  });

  it('takes the highest stable version NuGet lists, skipping pre-releases', async () => {
    assert.equal(latestStableVersion(['30.12.0', '31.9.3', '31.10.1', '31.11.0-preview1', '31.2.0']), '31.10.1');
    let asked = '';
    const version = await resolveLatestXperienceVersion({
      fetch: (async (url: string) => {
        asked = url;
        return jsonResponse({ versions: ['31.8.4', '31.10.0', '31.10.1', '32.0.0-rc.1'] });
      }) as typeof fetch,
    });
    assert.equal(version, '31.10.1');
    assert.equal(asked, 'https://api.nuget.org/v3-flatcontainer/kentico.xperience.webapp/index.json');
  });

  it('fails clearly when NuGet cannot be reached or answers nothing usable, never falling back', async () => {
    const offline = (async () => { throw new TypeError('fetch failed'); }) as typeof fetch;
    await assert.rejects(resolveLatestXperienceVersion({ fetch: offline }), /Could not find the latest Xperience by Kentico version on NuGet .*fetch failed.*--xperience-version/s);
    await assert.rejects(resolveLatestXperienceVersion({ fetch: (async () => jsonResponse({}, 503)) as typeof fetch }), /HTTP 503/);
    await assert.rejects(resolveLatestXperienceVersion({ fetch: (async () => jsonResponse({ versions: ['32.0.0-rc.1'] })) as typeof fetch }), /no stable version/);
  });
});

describe('the package pins', () => {
  it('moves the platform packages and leaves integrations on their own version line', () => {
    const updated = updateXperiencePackagePins(PROPS, '31.8.4', '31.10.1');
    assert.match(updated, /webapp" Version="31\.10\.1"/);
    assert.match(updated, /admin" Version="31\.10\.1"/);
    assert.match(updated, /ManagementApi" Version="31\.10\.1"/);
    assert.match(updated, /Lucene" Version="15\.0\.5"/);
    assert.match(updated, /xunit" Version="2\.9\.3"/);
    assert.equal(updateXperiencePackagePins(PROPS, '31.8', '31.10.1'), PROPS);
  });

  it('pins the patched Pkcs only on releases that resolve a vulnerable one', () => {
    assert.match(securityPinsFor('31.10.1'), /<PackageVersion Include="System\.Security\.Cryptography\.Pkcs" Version="10\.0\.15" \/>/);
    assert.match(securityPinsFor('31.8.4'), /Pkcs/);
    // 31.11.0 requires >= 10.0.15 itself; any pin could only fall behind it (NU1109).
    for (const version of ['31.11.0', '31.12.0', '32.0.0']) assert.doesNotMatch(securityPinsFor(version), /<PackageVersion/);
  });

  it('takes the security pin out when an update reaches a release that no longer needs it', () => {
    const pinned = PROPS.replace('  <ItemGroup>\n', `  <ItemGroup>\n${securityPinsFor('31.10.1')}\n`).replace(/31\.8\.4/g, '31.10.1');
    assert.match(updateXperiencePackagePins(pinned, '31.10.1', '31.10.2'), /Pkcs" Version="10\.0\.15"/);
    const updated = updateXperiencePackagePins(pinned, '31.10.1', '31.11.0');
    assert.doesNotMatch(updated, /Pkcs|advisory version/);
    assert.match(updated, /webapp" Version="31\.11\.0"/);
    assert.match(updated, /xunit" Version="2\.9\.3"/);
  });

  it('renders the workspace template with the pins for its version', async () => {
    const template = await readFile(path.join(import.meta.dirname, '..', '..', 'agent-resources', 'project', 'Directory.Packages.props.template'), 'utf8');
    assert.match(template, /\{\{SECURITY_PINS\}\}/);
    assert.doesNotMatch(template, /Cryptography\.Pkcs/, 'no fixed pin: it depends on the version built');
  });
});

describe('the in-place update', () => {
  async function workspace(t: { after: (fn: () => Promise<void>) => void }, version: string): Promise<string> {
    const dir = await mkdtemp(path.join(tmpdir(), 'kfb-xperience-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    await writeFile(path.join(dir, 'workspace-info.json'), JSON.stringify({ xperienceVersion: version, projectPath: 'Acme.Web', solutionPath: 'Acme.slnx' }), 'utf8');
    await writeFile(path.join(dir, 'Directory.Packages.props'), PROPS, 'utf8');
    return dir;
  }

  const result = (exitCode = 0, stdout = ''): RunNativeResult => ({ exitCode, stdout, stderr: '', logPath: '', command: '', timedOut: false, seconds: 0 });

  it('does nothing when the workspace is already at or above the version', async (t) => {
    const dir = await workspace(t, '31.10.1');
    const calls: string[] = [];
    const run = async (command: string, args: string[]) => (calls.push(`${command} ${args.join(' ')}`), result());
    for (const version of ['31.10.1', '31.9.0']) {
      assert.deepEqual(await updateXperienceVersion({ workspacePath: dir, version, logDirectory: dir, run, stop: async () => {} }), { updated: false, from: '31.10.1', to: '31.10.1' });
    }
    assert.deepEqual(calls, []);
  });

  it('runs the documented order: CI off with the old packages, bump, build, update, CI on, store, one commit', async (t) => {
    const dir = await workspace(t, '31.8.4');
    const calls: string[] = [];
    let propsAtBuild = '';
    const run = async (command: string, args: string[]) => {
      calls.push(`${command} ${args.join(' ')}`);
      if (args[0] === 'build') propsAtBuild = await readFile(path.join(dir, 'Directory.Packages.props'), 'utf8');
      return result(0, args[0] === 'rev-parse' ? 'abc123\n' : '');
    };
    const update = await updateXperienceVersion({ workspacePath: dir, version: '31.10.1', logDirectory: dir, run, stop: async () => {} });
    assert.deepEqual(update, { updated: true, from: '31.8.4', to: '31.10.1', commit: 'abc123' });
    assert.deepEqual(calls, [
      'dotnet run --no-launch-profile -- --kxp-ci-disable',
      'dotnet build Acme.slnx',
      'dotnet run --no-build --no-launch-profile -- --kxp-update --skip-confirmation',
      'dotnet run --no-build --no-launch-profile -- --kxp-ci-enable',
      'dotnet run --no-build --no-launch-profile -- --kxp-ci-store',
      'git add -A',
      'git commit -q -m Update Xperience by Kentico 31.8.4 -> 31.10.1',
      'git rev-parse HEAD',
    ]);
    assert.match(propsAtBuild, /webapp" Version="31\.10\.1"/);
    assert.equal(JSON.parse(await readFile(path.join(dir, 'workspace-info.json'), 'utf8')).xperienceVersion, '31.10.1');
  });

  it('puts the packages back and CI on again when the build fails', async (t) => {
    const dir = await workspace(t, '31.8.4');
    const calls: string[] = [];
    const run = async (command: string, args: string[]) => (calls.push(`${command} ${args.join(' ')}`), result(args[0] === 'build' ? 1 : 0));
    await assert.rejects(updateXperienceVersion({ workspacePath: dir, version: '31.10.1', logDirectory: dir, run, stop: async () => {} }), /failed at 'build' \(exit 1\)/);
    assert.deepEqual(calls, ['dotnet run --no-launch-profile -- --kxp-ci-disable', 'dotnet build Acme.slnx', 'dotnet run --no-launch-profile -- --kxp-ci-enable']);
    assert.equal(await readFile(path.join(dir, 'Directory.Packages.props'), 'utf8'), PROPS);
    assert.equal(JSON.parse(await readFile(path.join(dir, 'workspace-info.json'), 'utf8')).xperienceVersion, '31.8.4');
  });
});
