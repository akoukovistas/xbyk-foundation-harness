// The Xperience by Kentico version a workspace is built on. A fresh build takes the latest stable release from NuGet
// (the Management MCP's Form tools arrived in 31.10.0; the POC was pinned at 31.8.4 and had to update mid-run), and a
// stage that needs newer platform tooling than a resumed workspace has updates it in place first: port of
// Update-XperienceVersion and Update-XperiencePackagePin (POC scripts/modules/site.psm1 @ f419bff).
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { psString } from '../core/json.ts';
import { runNative, type RunNativeResult } from '../core/proc.ts';
import { getTailText } from '../core/text.ts';
import { scanStagedDiff } from './git.ts';
import { readWorkspaceInfo, saveWorkspaceInfo } from './info.ts';
import { readWorkspaceSecret } from './secrets.ts';
import { stopSite } from './site.ts';

/** The package whose version is the platform's (the project template and every Kentico.Xperience.* platform package follow it). */
export const PLATFORM_PACKAGE = 'Kentico.Xperience.WebApp';
export const NUGET_FLAT_CONTAINER = 'https://api.nuget.org/v3-flatcontainer';

/** Compares dotted numeric versions ('31.10.1' > '31.9.3'); a missing segment counts as 0. */
export function compareVersions(left: string, right: string): number {
  const a = left.split('.').map((part) => Number.parseInt(part, 10) || 0);
  const b = right.split('.').map((part) => Number.parseInt(part, 10) || 0);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const difference = (a[i] ?? 0) - (b[i] ?? 0);
    if (difference !== 0) return Math.sign(difference);
  }
  return 0;
}

/** The highest stable version in a NuGet version list (a pre-release has a '-' suffix). */
export function latestStableVersion(versions: readonly string[]): string | null {
  const stable = versions.filter((version) => /^\d+(\.\d+)*$/.test(version));
  return stable.length === 0 ? null : stable.reduce((best, version) => (compareVersions(version, best) > 0 ? version : best));
}

export interface ResolveVersionOptions {
  /** Stands in for the global fetch (tests). */
  fetch?: typeof fetch;
  timeoutMs?: number;
}

/**
 * The latest stable Kentico.Xperience.WebApp on nuget.org. Throws when NuGet cannot be reached rather than falling
 * back to a version nobody chose: the caller names one with --xperience-version instead.
 */
export async function resolveLatestXperienceVersion(options: ResolveVersionOptions = {}): Promise<string> {
  const url = `${NUGET_FLAT_CONTAINER}/${PLATFORM_PACKAGE.toLowerCase()}/index.json`;
  const fail = (reason: string) => new Error(
    `Could not find the latest Xperience by Kentico version on NuGet (${url}: ${reason}). Check the network, or pass --xperience-version <version> to build on a version you name.`,
  );
  let response: Response;
  try {
    response = await (options.fetch ?? fetch)(url, { signal: AbortSignal.timeout(options.timeoutMs ?? 30_000) });
  } catch (error) {
    throw fail((error as Error).message);
  }
  if (!response.ok) throw fail(`HTTP ${response.status}`);
  let body: unknown;
  try {
    body = await response.json();
  } catch (error) {
    throw fail(`not JSON (${(error as Error).message})`);
  }
  const versions = (body as { versions?: unknown }).versions;
  const latest = Array.isArray(versions) ? latestStableVersion(versions.filter((v): v is string => typeof v === 'string')) : null;
  if (!latest) throw fail('no stable version listed');
  return latest;
}

/**
 * Transitive packages an older Xperience release resolves at a version with a security advisory, the patched version
 * to pin, and the first release that requires a patched version itself. From that release on the pin is left out: a
 * central pin below what the platform requires fails the restore (NU1109), which is how a fixed pin broke builds on
 * the latest release (31.11.0 requires System.Security.Cryptography.Pkcs >= 10.0.15; the pin said 10.0.14).
 */
export const SECURITY_PINS: readonly { package: string; version: string; until: string; advisories: string }[] = [
  { package: 'System.Security.Cryptography.Pkcs', version: '10.0.15', until: '31.11.0', advisories: 'GHSA-846f-f764-76mx (high), GHSA-2fmv-rv2c-59x7 (moderate)' },
];

/** The <PackageVersion> lines Directory.Packages.props needs for `xperienceVersion` (empty on current releases). */
export function securityPinsFor(xperienceVersion: string, indent = '    '): string {
  const lines = SECURITY_PINS
    .filter((pin) => compareVersions(xperienceVersion, pin.until) < 0)
    .map((pin) => `${indent}<!-- Xperience before ${pin.until} resolves an advisory version: ${pin.advisories}. -->\n${indent}<PackageVersion Include="${pin.package}" Version="${pin.version}" />`);
  return lines.length > 0 ? lines.join('\n') : `${indent}<!-- None: Xperience ${xperienceVersion} requires patched versions itself. -->`;
}

/**
 * Directory.Packages.props with the platform packages moved from one version to another. Only packages pinned at the
 * platform version move: integrations such as Kentico.Xperience.Lucene share the name prefix but have their own version
 * line (15.x), and asking NuGet for 31.10.1 of them fails the restore (NU1102). Kentico.Xperience.ManagementApi moves.
 * Security pins the new version no longer needs are taken out, since the platform may require more than they pin.
 */
export function updateXperiencePackagePins(packagesProps: string, fromVersion: string, toVersion: string): string {
  const pin = fromVersion.replace(/\./g, '\\.');
  let updated = packagesProps.replace(
    new RegExp(`(<PackageVersion\\s+Include="kentico\\.xperience\\.[^"]+"\\s+Version=")${pin}(")`, 'gi'),
    (_whole, before: string, after: string) => `${before}${toVersion}${after}`,
  );
  if (updated === packagesProps) return packagesProps;
  for (const security of SECURITY_PINS) {
    if (compareVersions(toVersion, security.until) < 0) continue;
    const name = security.package.replace(/\./g, '\\.');
    updated = updated.replace(new RegExp(`[ \\t]*(<!--[^\\n]*-->\\r?\\n[ \\t]*)?<PackageVersion\\s+Include="${name}"\\s+Version="[^"]*"\\s*/>\\r?\\n`, 'i'), '');
  }
  return updated;
}

export interface UpdateXperienceOptions {
  workspacePath: string;
  /** The lowest version the next stage needs, e.g. 31.10.1. */
  version: string;
  /** Where the update's logs go. */
  logDirectory: string;
  /** Stands in for runNative (tests). */
  run?: (command: string, args: string[], options: { cwd: string; logFile: string }) => Promise<RunNativeResult>;
  /** Stands in for stopSite (tests). */
  stop?: (workspacePath: string) => Promise<unknown>;
  log?: (line: string) => void;
}

export interface UpdateXperienceResult {
  updated: boolean;
  from: string;
  to: string;
  commit?: string;
}

/**
 * Updates a workspace's Xperience packages and database to `version` the documented way for a CI project, and commits
 * the result; `updated: false` when the workspace is already at or above it. The order is the one the POC learned the
 * hard way (Districtsite): CI is disabled with the OLD binaries, because a new build refuses to start against the old
 * database ("The database version does not match the project version").
 */
export async function updateXperienceVersion(options: UpdateXperienceOptions): Promise<UpdateXperienceResult> {
  const workspacePath = path.resolve(options.workspacePath);
  const info = await readWorkspaceInfo(workspacePath);
  const current = psString(info.xperienceVersion);
  if (current && compareVersions(current, options.version) >= 0) return { updated: false, from: current, to: current };
  if (!current) throw new Error(`workspace-info.json in ${workspacePath} records no xperienceVersion, so it cannot be updated to ${options.version}.`);

  const log = options.log ?? (() => {});
  const run = options.run ?? ((command, args, runOptions) => runNative(command, args, {
    ...runOptions, env: { ASPNETCORE_ENVIRONMENT: 'Development' }, timeoutMs: 30 * 60_000,
  }));
  const projectFullPath = path.join(workspacePath, psString(info.projectPath));
  const solution = psString(info.solutionPath);
  const propsPath = path.join(workspacePath, 'Directory.Packages.props');
  const props = await readFile(propsPath, 'utf8');

  const step = async (name: string, cwd: string, args: string[]) => {
    const logFile = path.join(options.logDirectory, `xperience-update-${name}.log`);
    log(`  ${name}: dotnet ${args.join(' ')}`);
    const result = await run('dotnet', args, { cwd, logFile });
    if (result.exitCode !== 0) {
      throw new Error(`Updating Xperience ${current} -> ${options.version} failed at '${name}' (exit ${result.exitCode}); see ${logFile}.\n${await getTailText(logFile, 20)}`);
    }
  };

  await (options.stop ?? stopSite)(workspacePath);
  // 1. CI off, with the packages the database was made with.
  await step('ci-disable', projectFullPath, ['run', '--no-launch-profile', '--', '--kxp-ci-disable']);
  try {
    // 2. The platform packages, and a build against them.
    await writeFile(propsPath, updateXperiencePackagePins(props, current, options.version), 'utf8');
    await step('build', workspacePath, ['build', solution]);
  } catch (error) {
    // Nothing but CI has changed yet: the packages go back and CI on again, so the workspace is as it was.
    await writeFile(propsPath, props, 'utf8');
    await run('dotnet', ['run', '--no-launch-profile', '--', '--kxp-ci-enable'], { cwd: projectFullPath, logFile: path.join(options.logDirectory, 'xperience-update-ci-reenable.log') });
    throw error;
  }
  // 3. The database, then CI on and everything serialized again.
  await step('update', projectFullPath, ['run', '--no-build', '--no-launch-profile', '--', '--kxp-update', '--skip-confirmation']);
  await step('ci-enable', projectFullPath, ['run', '--no-build', '--no-launch-profile', '--', '--kxp-ci-enable']);
  await step('ci-store', projectFullPath, ['run', '--no-build', '--no-launch-profile', '--', '--kxp-ci-store']);

  // 4. One commit.
  info.xperienceVersion = options.version;
  await saveWorkspaceInfo(workspacePath, info);
  const git = (args: string[]) => run('git', args, { cwd: workspacePath, logFile: path.join(options.logDirectory, 'xperience-update-git.log') });
  if ((await git(['add', '-A'])).exitCode !== 0) throw new Error(`git add -A failed in ${workspacePath} after the Xperience update.`);
  const secret = await readWorkspaceSecret(workspacePath).catch(() => ({} as Record<string, unknown>));
  const leaks = await scanStagedDiff(workspacePath, {
    adminPassword: psString(secret.AdminPassword),
    hashStringSalt: psString(secret.HashStringSalt),
    managementApiSecret: psString(secret.ManagementApiSecret),
  }, psString(info.licenseFile) || undefined);
  if (leaks.length > 0) throw new Error(`Refusing to commit the Xperience update: the staged diff carries generated secrets (${leaks.join('; ')}).`);
  const commit = await git(['commit', '-q', '-m', `Update Xperience by Kentico ${current} -> ${options.version}`]);
  if (commit.exitCode !== 0) throw new Error(`git commit (Xperience update) failed in ${workspacePath}.`);
  const head = (await git(['rev-parse', 'HEAD'])).stdout.trim();
  return { updated: true, from: current, to: options.version, commit: head };
}
