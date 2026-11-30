// Preflight: checks the tools, services and files a build needs and writes the environment record the run's evidence
// is anchored to (runs/<runId>/environment.json). Port of scripts/Test-Environment.ps1. Blocking checks fail the build
// unless it ignores preflight; advisory ones are recorded.
//
// Different on purpose: a dry run records the Claude stub instead of asking the real CLI for its version and MCP
// servers (the POC asked the real CLI even in a dry run, which CI must never do).
import { randomUUID } from 'node:crypto';
import { existsSync, statfsSync, statSync } from 'node:fs';
import { hostname, release, tmpdir, type as osType } from 'node:os';
import { rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { parseMcpListOutput } from '../claude/mcp-list.ts';
import { getClaudeVersion } from '../claude/runner.ts';
import { roundTripTimestamp } from '../core/journal.ts';
import { writeJsonFile } from '../core/json.ts';
import { runNative } from '../core/proc.ts';
import { REPO_ROOT } from '../packs/loader.ts';
import { installedTemplateVersion } from '../platform/dotnet-templates.ts';
import { findExecutable } from '../platform/exe.ts';
import type { Logger } from './context.ts';
import { roundHalfEven } from './numbers.ts';

export interface EnvironmentCheck {
  name: string;
  status: 'ok' | 'warning' | 'blocker';
  detail: string;
  remedy: string | null;
}

export interface EnvironmentRecord {
  checkedAt: string;
  machine: string;
  node: string;
  os: string;
  dotnetSdks: string[];
  dotnetRuntimes: string[];
  templateVersion: string | null;
  xperienceVersion: string;
  npm: string | null;
  git: string | null;
  claude: string | null;
  mcpServers: Record<string, string>;
  sqlServer: string;
  localDbInstances: string[];
  licenseFile: string | null;
  workspaceRoot: string;
  freeDiskGb: number | null;
  checks: EnvironmentCheck[];
}

export interface PreflightOptions {
  licenseFile?: string | null;
  sqlServer: string;
  xperienceVersion: string;
  workspaceRoot: string;
  dryRun: boolean;
  /** Minimum Claude Code version the harness flags were verified against. */
  minimumClaudeVersion?: string;
  minimumFreeDiskGb?: number;
  /** Write the record here. */
  outPath?: string;
  /** Report blocking failures instead of throwing. */
  warnOnly?: boolean;
  claudeCommand?: readonly string[];
  /** Harness repository root, where vendor/design-validation lives; default this repository. */
  harnessRoot?: string;
  log: Logger;
}

export type Preflight = (options: PreflightOptions) => Promise<EnvironmentRecord>;

export class PreflightError extends Error {}

function compareVersion(left: string, right: string): number {
  const parse = (text: string) => (/\d+(\.\d+)*/.exec(text)?.[0] ?? '0').split('.').map(Number);
  const a = parse(left);
  const b = parse(right);
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) return Math.sign(difference);
  }
  return 0;
}

async function capture(command: string, args: string[]): Promise<{ exitCode: number; stdout: string; stderr: string } | null> {
  if (!findExecutable(command)) return null;
  const logFile = path.join(tmpdir(), `kfb-preflight-${randomUUID()}.log`);
  try {
    return await runNative(command, args, { cwd: tmpdir(), logFile, timeoutMs: 120_000 });
  } catch {
    return null;
  } finally {
    await rm(logFile, { force: true });
  }
}

const lines = (text: string) => text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

/**
 * The design gate's comparer (vendor/design-validation) launches Chromium through its own Playwright. Without either,
 * every design gate ends in a harness error instead of a verdict (POC #11), so both are preflight blockers. The browser
 * is located by asking that Playwright for its executable path, not by guessing its cache folders.
 */
export async function checkDesignValidation(harnessRoot: string): Promise<EnvironmentCheck[]> {
  const vendor = path.join(harnessRoot, 'vendor', 'design-validation');
  const prefix = path.relative(process.cwd(), vendor) || '.';
  const install = `npm --prefix ${prefix} ci`;
  const browser = `npm --prefix ${prefix} exec -- playwright install chromium`;
  const name = 'Design comparer (Playwright)';
  const playwrightDir = path.join(vendor, 'node_modules', 'playwright');
  if (!existsSync(path.join(playwrightDir, 'package.json'))) {
    return [{ name, status: 'blocker', detail: `${playwrightDir} is missing, so the design gate cannot run.`, remedy: `${install} && ${browser}` }];
  }
  let executable: string;
  let version: string;
  try {
    const require = createRequire(path.join(vendor, 'package.json'));
    version = String((require('playwright/package.json') as { version?: unknown }).version ?? '');
    type Browser = { executablePath(): string };
    const playwright = (await import(pathToFileURL(require.resolve('playwright')).href)) as { chromium?: Browser; default?: { chromium?: Browser } };
    const chromium = playwright.chromium ?? playwright.default?.chromium;
    if (!chromium) throw new Error('it exports no chromium');
    executable = chromium.executablePath();
  } catch (error) {
    return [{ name, status: 'blocker', detail: `Playwright in ${vendor} could not be loaded: ${(error as Error).message}`, remedy: install }];
  }
  const checks: EnvironmentCheck[] = [{ name, status: 'ok', detail: `playwright ${version}`, remedy: null }];
  if (executable && existsSync(executable)) checks.push({ name: 'Playwright Chromium', status: 'ok', detail: executable, remedy: null });
  else checks.push({ name: 'Playwright Chromium', status: 'blocker', detail: `Playwright ${version} expects Chromium at ${executable || '(no path)'}, which is not installed, so the design gate cannot open a browser.`, remedy: browser });
  return checks;
}

/** Test-Environment.ps1. */
/** Where the Kentico feedback MCP is served; partners get a key from Kentico. */
export const FEEDBACK_MCP_URL = 'https://feedback-mcp.kentico.ai/mcp';

/**
 * The Kentico feedback MCP, from its `claude mcp list` state (undefined: not registered). Optional, so never a blocker,
 * but it is how partners' builds tell Kentico what got in the way, so a missing key is named with how to add one.
 */
export function feedbackMcpCheck(state: string | undefined): EnvironmentCheck {
  const name = 'Kentico feedback MCP';
  if (state === 'connected') return { name, status: 'ok', detail: 'kentico-feedback connected; builders report friction through it.', remedy: null };
  if (state === undefined) {
    return {
      name, status: 'warning',
      detail: 'kentico-feedback is not registered (no key set up): builds will send Kentico no feedback. Optional, but expected of Kentico partners.',
      remedy: `Get a key from Kentico, then: claude mcp add --scope user --transport http kentico-feedback ${FEEDBACK_MCP_URL} --header "Authorization: Bearer <key>"`,
    };
  }
  return {
    name, status: 'warning',
    detail: `kentico-feedback is registered but ${state === 'needs-authentication' ? 'needs authentication' : 'not connected'}: builds will send Kentico no feedback.`,
    remedy: `Check it is registered at ${FEEDBACK_MCP_URL} with a current key (claude mcp list shows its state); an older registration may point at a host that no longer exists. Re-add it with claude mcp remove kentico-feedback -s user, then the add command.`,
  };
}

export async function testEnvironment(options: PreflightOptions): Promise<EnvironmentRecord> {
  const checks: EnvironmentCheck[] = [];
  const add = (name: string, status: EnvironmentCheck['status'], detail: string, remedy: string | null = null) => {
    checks.push({ name, status, detail, remedy });
    const marker = status === 'ok' ? '[ok]   ' : status === 'warning' ? '[warn] ' : '[BLOCK]';
    options.log.info(`${marker} ${name} - ${detail}`);
    if (remedy && status !== 'ok') options.log.info(`        -> ${remedy}`);
  };

  // ------------------------------------------------------------------ dotnet ---
  let dotnetSdks: string[] = [];
  let dotnetRuntimes: string[] = [];
  let templateVersion: string | null = null;
  const sdks = await capture('dotnet', ['--list-sdks']);
  if (!sdks) {
    add('dotnet SDK', 'blocker', 'dotnet is not on PATH.', 'Install the .NET 10 SDK.');
  } else {
    dotnetSdks = lines(sdks.stdout);
    dotnetRuntimes = lines((await capture('dotnet', ['--list-runtimes']))?.stdout ?? '');
    if (dotnetSdks.length === 0) {
      add('dotnet SDK', 'blocker', 'No SDK is installed.', 'Install the .NET 10 SDK.');
    } else {
      const latestSdk = dotnetSdks.at(-1)!.split(' ')[0];
      add('dotnet SDK', 'ok', latestSdk);
      const sdkMajor = Number(latestSdk.split('-')[0].split('.')[0]);
      const aspNet = dotnetRuntimes.filter((r) => r.startsWith('Microsoft.AspNetCore.App')).map((r) => r.split(' ')[1]);
      const matching = aspNet.filter((v) => Number(v.split('-')[0].split('.')[0]) === sdkMajor);
      if (matching.length > 0) add('ASP.NET Core runtime', 'ok', matching.join(', '));
      // An SDK alone builds but cannot run - dotnet run exits 150 "framework not found".
      else add('ASP.NET Core runtime', 'blocker', `No ASP.NET Core ${sdkMajor}.x runtime alongside SDK ${latestSdk} (found: ${aspNet.join(', ')}).`, `Install the ASP.NET Core ${sdkMajor}.0 runtime.`);
    }
    const installed = await capture('dotnet', ['new', 'uninstall']);
    const text = `${installed?.stdout ?? ''}\n${installed?.stderr ?? ''}`;
    const listed = installedTemplateVersion(text);
    if (listed) {
      templateVersion = listed;
      add('Kentico.Xperience.Templates', templateVersion === options.xperienceVersion ? 'ok' : 'warning',
        templateVersion === options.xperienceVersion ? templateVersion : `${templateVersion} installed; the build uses ${options.xperienceVersion}`,
        `Provisioning installs ${options.xperienceVersion} when it differs.`);
    } else {
      const pinned = /^\d+(\.\d+)+$/.test(options.xperienceVersion) ? `@${options.xperienceVersion}` : '';
      add('Kentico.Xperience.Templates', 'warning', 'Not installed.', `dotnet new install Kentico.Xperience.Templates${pinned}`);
    }
  }

  // --------------------------------------------------------------------- SQL ---
  let localDbInstances: string[] = [];
  if (/^\(localdb\)/i.test(options.sqlServer)) {
    if (!findExecutable('sqllocaldb')) {
      add('SQL LocalDB', 'blocker', 'sqllocaldb is not on PATH.', 'Install SQL Server Express LocalDB, or pass --sql-server for another instance.');
    } else {
      const instance = options.sqlServer.split('\\').at(-1)!;
      localDbInstances = lines((await capture('sqllocaldb', ['info']))?.stdout ?? '');
      // LocalDB shuts an idle instance down; the run needs it started, not merely present.
      const started = await capture('sqllocaldb', ['start', instance]);
      if (started && started.exitCode === 0) add('SQL LocalDB', 'ok', `${instance} started (${localDbInstances.join(', ')}).`);
      else add('SQL LocalDB', 'blocker', `sqllocaldb start ${instance} failed: ${(started?.stdout ?? '').trim()} ${(started?.stderr ?? '').trim()}`.trim(), `sqllocaldb create ${instance} -s`);
    }
  } else {
    add('SQL Server', 'warning', `Using ${options.sqlServer}; reachability is not probed here.`);
  }

  // -------------------------------------------------------------- node, git ---
  const nodeVersion = process.version;
  add('Node.js', compareVersion(nodeVersion, '22.18') >= 0 ? 'ok' : 'blocker', nodeVersion, 'Node 22.18+ runs the harness, the gates, Playwright and the Management MCP.');
  const npm = await capture('npm', ['--version']);
  const npmVersion = npm ? npm.stdout.trim() : null;
  if (npm) add('npm', 'ok', npmVersion!);
  else add('npm', 'blocker', 'npm is not on PATH.', 'Install Node.js (npm ships with it).');
  const git = await capture('git', ['--version']);
  const gitVersion = git ? git.stdout.trim() : null;
  if (git) {
    add('git', 'ok', gitVersion!);
    if (process.platform === 'win32') {
      const longPaths = (await capture('git', ['config', '--global', 'core.longpaths']))?.stdout.trim();
      if (longPaths === 'true') add('git core.longpaths', 'ok', 'enabled');
      else add('git core.longpaths', 'warning', 'not enabled globally', 'git config --global core.longpaths true (Xperience CI paths exceed 260 characters).');
    }
  } else {
    add('git', 'blocker', 'git is not on PATH.', 'Install git.');
  }

  // ------------------------------------------------------------------ claude ---
  let claudeVersion: string | null = null;
  let mcpServers: Record<string, string> = {};
  if (options.dryRun) {
    claudeVersion = 'stub (--dry-run)';
    add('Claude Code', 'ok', 'dry run: the Claude stub stands in for every session');
  } else {
    claudeVersion = await getClaudeVersion({ command: options.claudeCommand });
    const minimum = options.minimumClaudeVersion ?? '2.1.268';
    if (!claudeVersion) {
      add('Claude Code', 'blocker', 'claude is not on PATH or did not report a version.', 'Install Claude Code and sign in.');
    } else {
      add('Claude Code', compareVersion(claudeVersion, minimum) >= 0 ? 'ok' : 'blocker', claudeVersion, `The harness flags were verified on ${minimum}; upgrade before running.`);
      const command = options.claudeCommand && options.claudeCommand.length > 0 ? [...options.claudeCommand] : ['claude'];
      const listed = await capture(command[0], [...command.slice(1), 'mcp', 'list']);
      mcpServers = Object.fromEntries(parseMcpListOutput(`${listed?.stdout ?? ''}\n${listed?.stderr ?? ''}`));
      const docs = Object.keys(mcpServers).filter((name) => /kentico.*docs|docs.*kentico/i.test(name));
      const connectedDocs = docs.filter((name) => mcpServers[name] === 'connected');
      // F-01: a Docs MCP that is registered but not authorized reports Connected and fails every call.
      if (connectedDocs.length > 0) add('Kentico Docs MCP', 'ok', connectedDocs.join(', '));
      else add('Kentico Docs MCP', 'blocker', `No connected Kentico Docs MCP (found: ${docs.join(', ')}).`, 'Add the claude.ai Kentico Docs connector, or register the http server and complete its OAuth flow.');
      const feedback = feedbackMcpCheck(mcpServers['kentico-feedback']);
      add(feedback.name, feedback.status, feedback.detail, feedback.remedy);
      const notConnected = Object.keys(mcpServers).filter((name) => mcpServers[name] !== 'connected');
      if (notConnected.length > 0) add('MCP servers connected', 'warning', `Not connected: ${notConnected.join(', ')}`, 'Only servers this build depends on block; the stage mcp gate re-checks them in the workspace.');
    }
  }

  // ------------------------------------------------------- design comparer ---
  for (const check of await checkDesignValidation(options.harnessRoot ?? REPO_ROOT)) add(check.name, check.status, check.detail, check.remedy);

  // ----------------------------------------------------------------- licence ---
  // The path is checked, never the content: the harness must not read the key.
  const licenseFile = options.licenseFile || null;
  if (!licenseFile) add('Xperience license', 'blocker', 'No --license and no XBYK_LICENSE_FILE.', 'Pass --license <path> or set XBYK_LICENSE_FILE.');
  else if (!existsSync(licenseFile) || !statSync(licenseFile).isFile()) add('Xperience license', 'blocker', `License file not found: ${licenseFile}`, 'Point --license at the license text file.');
  else add('Xperience license', 'ok', `present at ${licenseFile}`);

  // -------------------------------------------------------------------- disk ---
  let freeDiskGb: number | null = null;
  const minimumFree = options.minimumFreeDiskGb ?? 15;
  try {
    let probe = path.resolve(options.workspaceRoot);
    while (!existsSync(probe) && path.dirname(probe) !== probe) probe = path.dirname(probe);
    const stats = statfsSync(probe);
    freeDiskGb = roundHalfEven((stats.bavail * stats.bsize) / 1024 ** 3, 1);
    add('Free disk', freeDiskGb >= minimumFree ? 'ok' : 'warning', `${freeDiskGb} GB free for ${options.workspaceRoot}`, `A workspace plus its database needs roughly ${minimumFree} GB.`);
  } catch (error) {
    add('Free disk', 'warning', `Could not read free space for ${options.workspaceRoot} (${(error as Error).message}).`);
  }

  const record: EnvironmentRecord = {
    checkedAt: roundTripTimestamp(),
    machine: hostname(),
    node: nodeVersion,
    os: `${osType()} ${release()}`,
    dotnetSdks,
    dotnetRuntimes,
    templateVersion,
    xperienceVersion: options.xperienceVersion,
    npm: npmVersion,
    git: gitVersion,
    claude: claudeVersion,
    mcpServers,
    sqlServer: options.sqlServer,
    localDbInstances,
    licenseFile,
    workspaceRoot: options.workspaceRoot,
    freeDiskGb,
    checks,
  };
  if (options.outPath) {
    await writeJsonFile(options.outPath, record);
    options.log.info(`Environment record written to ${options.outPath}`);
  }
  const blockers = checks.filter((c) => c.status === 'blocker');
  if (blockers.length > 0 && !options.warnOnly) {
    throw new PreflightError(`Preflight failed: ${blockers.length} blocking problem(s) - ${blockers.map((b) => b.name).join(', ')}.`);
  }
  return record;
}
