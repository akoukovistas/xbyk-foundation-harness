// Lifecycle of the generated Xperience site: start, stop, restart, readiness probe and status. Port of the POC's
// scripts/modules/site.psm1 (also copied into every workspace as tools/modules/site.psm1, which the builders run
// through tools/Start-Site.ps1 and friends; M8 replaces those with workspace-tools/lib/site.mjs).
//
// The record is the POC's: .harness/site.pid, a JSON object { processId, startedAt, bindingUrls, healthUrl,
// projectPath, outLog, errLog }, so a workspace either harness started can be stopped or resumed by the other.
//
// Kentico parses the application's own command line and rejects --urls, so the bindings go in ASPNETCORE_URLS with
// --no-launch-profile, and --no-launch-profile drops the profile's environment, so ASPNETCORE_ENVIRONMENT is set too.
//
// Differences from the POC, on purpose:
// - stdout and stderr go to .harness/site.out.log and site.err.log while the site runs. The POC redirected them to
//   pipes, buffered them in memory and wrote the two files only when the start failed, so the logs the record names
//   never existed for a running site.
// - A recorded pid counts as the site only while its image is dotnet or the project's apphost; the POC killed whatever
//   process tree had inherited a stale pid.
// - Stopping also frees the binding ports: a Kestrel host orphaned by an earlier crash keeps listening after its
//   `dotnet run` parent is gone, which taskkill /T can no longer reach through the parent chain. Only a dotnet or
//   apphost listener is killed.
import { execFile, spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, rmSync } from 'node:fs';
import path from 'node:path';

import { readJsonFile, writeJsonFile } from '../core/json.ts';
import { roundTripTimestamp } from '../core/journal.ts';
import { isProcessAlive, killTree, mergeEnv, runNative } from '../core/proc.ts';
import { nativeCommand } from '../platform/exe.ts';
import type { SiteControl, SiteStatus } from '../pipeline/contracts.ts';
import { httpRequest } from './http.ts';

const isWindows = process.platform === 'win32';

/** The POC's record of a running site. */
export interface SiteRecord {
  processId: number;
  startedAt: string;
  bindingUrls: string;
  healthUrl: string;
  projectPath: string;
  outLog: string;
  errLog: string;
}

/** SiteStatus with what the POC's Get-SiteStatus also returned. */
export interface SiteStatusDetail extends SiteStatus {
  healthUrl: string | null;
  bindingUrls: string | null;
  outLog: string | null;
  errLog: string | null;
  /** stopSite only: whether a running site process was stopped (the POC's Stop-Site return value). */
  stopped?: boolean;
}

export interface StartSiteOptions {
  timeoutSeconds?: number;
  /** Build before starting instead of requiring an up-to-date build output (dotnet run without --no-build). */
  build?: boolean;
  /** Extra variables for the site process only. */
  env?: Record<string, string>;
  /** Defaults to workspace-info.json's projectPath. */
  projectPath?: string;
  /** Semicolon-separated ASPNETCORE_URLS; defaults to workspace-info.json's bindingUrls. */
  bindingUrls?: string;
  /** Origin whose /_harness/health is polled; defaults to the first binding. */
  probeOrigin?: string;
}

export interface RestartSiteOptions extends StartSiteOptions {
  /** Skip the build between stop and start (the caller has just built). */
  noBuild?: boolean;
  /** Defaults to workspace-info.json's solutionPath. */
  solutionPath?: string;
}

export function sitePidPath(workspacePath: string): string {
  return path.join(workspacePath, '.harness', 'site.pid');
}

/** The harness health endpoint on a site origin. */
export function siteHealthUrl(origin: string): string {
  return `${origin.replace(/\/+$/, '')}/_harness/health`;
}

async function readRecord(workspacePath: string): Promise<Partial<SiteRecord> | null> {
  const record = await readJsonFile(sitePidPath(workspacePath));
  return record && typeof record === 'object' && !Array.isArray(record) ? (record as Partial<SiteRecord>) : null;
}

async function readInfo(workspacePath: string): Promise<Record<string, unknown>> {
  const info = await readJsonFile(path.join(workspacePath, 'workspace-info.json'));
  return info && typeof info === 'object' ? (info as Record<string, unknown>) : {};
}

const text = (value: unknown): string => (typeof value === 'string' ? value : value === null || value === undefined ? '' : String(value));

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// ------------------------------------------------------------------ processes ---

function execText(file: string, args: string[], timeoutMs = 15_000): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(file, args, { windowsHide: true, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => {
      resolve(error && !stdout ? null : String(stdout));
    });
  });
}

/** The image name of a running process (`dotnet`, `Demo.Web`), without `.exe`; null when it is gone or unknown. */
export async function processImageName(pid: number): Promise<string | null> {
  if (!isProcessAlive(pid)) return null;
  if (isWindows) {
    const output = await execText('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH']);
    const match = output ? /^"([^"]+)","(\d+)"/m.exec(output) : null;
    return match && Number(match[2]) === pid ? match[1].replace(/\.exe$/i, '') : null;
  }
  const output = await execText('ps', ['-p', String(pid), '-o', 'comm=']);
  const name = output?.trim();
  return name ? path.basename(name) : null;
}

/** Image names, besides the project's apphost, that count as the site; tests add the stand-ins they run. */
export const siteProcessNames: string[] = ['dotnet'];

/** Whether an image name is the site: dotnet (the `dotnet run` root) or the project's apphost. */
export function isSiteImage(image: string | null, projectPath: string): boolean {
  if (!image) return false;
  const apphost = path.basename(projectPath.replace(/[\\/]+$/, ''));
  return [...siteProcessNames, apphost].some((name) => name && name.toLowerCase() === image.toLowerCase());
}

/** The pids listening on any of the TCP ports (netstat -ano on Windows, lsof elsewhere). */
export async function findPortListeners(ports: readonly number[]): Promise<number[]> {
  const wanted = new Set(ports.filter((port) => Number.isInteger(port) && port > 0));
  if (wanted.size === 0) return [];
  const pids = new Set<number>();
  if (isWindows) {
    const output = (await execText('netstat', ['-ano'])) ?? '';
    for (const line of output.split(/\r?\n/)) {
      // "  TCP    127.0.0.1:60183    0.0.0.0:0    LISTENING    1234" and "  TCP    [::1]:60183    [::]:0    LISTENING    1234"
      const match = /^\s*TCP\s+(\S+):(\d+)\s+\S+\s+LISTENING\s+(\d+)\s*$/i.exec(line);
      if (match && wanted.has(Number(match[2])) && Number(match[3]) > 0) pids.add(Number(match[3]));
    }
    return [...pids];
  }
  for (const port of wanted) {
    const output = await execText('lsof', ['-nP', '-t', `-iTCP:${port}`, '-sTCP:LISTEN']);
    for (const line of (output ?? '').split(/\r?\n/)) if (/^\d+$/.test(line.trim())) pids.add(Number(line.trim()));
  }
  return [...pids];
}

/** The ports of a semicolon-separated binding list. */
export function bindingPorts(bindingUrls: string): number[] {
  return bindingUrls
    .split(';')
    .map((url) => url.trim())
    .filter(Boolean)
    .map((url) => {
      try {
        const parsed = new URL(url);
        return Number(parsed.port || (parsed.protocol === 'https:' ? 443 : 80));
      } catch {
        return 0;
      }
    })
    .filter((port) => port > 0);
}

/** Kills every dotnet or apphost process still listening on the ports and waits until they are free. */
async function freePorts(ports: readonly number[], projectPath: string, waitMs = 30_000): Promise<number[]> {
  const killed: number[] = [];
  for (const pid of await findPortListeners(ports)) {
    if (pid === process.pid) continue;
    if (!isSiteImage(await processImageName(pid), projectPath)) continue;
    await killTree(pid, { graceMs: 5000 });
    killed.push(pid);
  }
  if (killed.length > 0) {
    const deadline = Date.now() + waitMs;
    while (Date.now() < deadline && killed.some((pid) => isProcessAlive(pid))) await delay(200);
  }
  return killed;
}

// ------------------------------------------------------------------- status ---

/** Get-SiteStatus: whether the recorded site process is alive and its health endpoint answers 200. */
export async function getSiteStatus(workspacePath: string, options: { probeOrigin?: string } = {}): Promise<SiteStatusDetail> {
  const record = await readRecord(workspacePath);
  const pid = Number(record?.processId ?? 0) || 0;
  const projectPath = text(record?.projectPath);
  let running = false;
  if (pid > 0 && isProcessAlive(pid)) {
    const image = await processImageName(pid);
    // Without an image name (tasklist or ps unavailable) the POC's rule stands: alive is running.
    running = image === null ? isProcessAlive(pid) : isSiteImage(image, projectPath || 'dotnet');
  }

  let healthUrl = text(record?.healthUrl) || null;
  if (options.probeOrigin) healthUrl = siteHealthUrl(options.probeOrigin);
  let healthy = false;
  if (healthUrl) {
    try {
      healthy = (await httpRequest(healthUrl, { timeoutMs: 5000 })).status === 200;
    } catch {
      healthy = false;
    }
  }
  const bindingUrls = text(record?.bindingUrls) || null;
  const origin = options.probeOrigin ?? (bindingUrls ? bindingUrls.split(';')[0] : null) ?? null;
  return {
    running,
    pid: pid > 0 ? pid : null,
    url: origin,
    healthy,
    healthUrl,
    bindingUrls,
    outLog: text(record?.outLog) || null,
    errLog: text(record?.errLog) || null,
  };
}

// -------------------------------------------------------------------- start ---

/** Start-Site: starts the built site on the workspace's bindings and waits for /_harness/health; reuses a healthy one. */
export async function startSite(workspacePath: string, options: StartSiteOptions = {}): Promise<SiteStatusDetail> {
  const info = await readInfo(workspacePath);
  const projectPath = options.projectPath ?? text(info.projectPath);
  const bindingUrls = options.bindingUrls ?? text(info.bindingUrls);
  if (!projectPath || !bindingUrls) {
    throw new Error(`Cannot start the site: projectPath/bindingUrls are neither given nor recorded in ${path.join(workspacePath, 'workspace-info.json')}.`);
  }
  const probeOrigin = options.probeOrigin ?? bindingUrls.split(';')[0];
  const healthUrl = siteHealthUrl(probeOrigin);
  const timeoutSeconds = options.timeoutSeconds ?? 300;

  const status = await getSiteStatus(workspacePath, { probeOrigin });
  if (status.running && status.healthy) return status;
  if (status.running) await stopSite(workspacePath);
  else await freePorts(bindingPorts(bindingUrls), projectPath);

  const harnessDirectory = path.join(workspacePath, '.harness');
  mkdirSync(harnessDirectory, { recursive: true });
  const outLog = path.join(harnessDirectory, 'site.out.log');
  const errLog = path.join(harnessDirectory, 'site.err.log');

  const args = ['run', '--project', projectPath, '--no-launch-profile'];
  if (!options.build) args.push('--no-build');
  const env = mergeEnv({ ASPNETCORE_URLS: bindingUrls, ASPNETCORE_ENVIRONMENT: 'Development', ...options.env });
  const native = nativeCommand('dotnet', args, env);

  const outFd = openSync(outLog, 'w');
  const errFd = openSync(errLog, 'w');
  let exitCode: number | null | undefined;
  let child;
  try {
    child = spawn(native.file, native.args, {
      cwd: workspacePath,
      env,
      stdio: ['ignore', outFd, errFd],
      windowsHide: true,
      windowsVerbatimArguments: native.windowsVerbatimArguments,
      // POSIX: its own process group, so killTree reaches the Kestrel host. The site outlives this process (a tool
      // started it for a builder), so it is not tracked for the exit hook.
      detached: !isWindows,
    });
  } finally {
    closeSync(outFd);
    closeSync(errFd);
  }
  const started = await new Promise<number>((resolve, reject) => {
    child.once('error', reject);
    child.once('spawn', () => resolve(child.pid!));
  });
  child.once('exit', (code, signal) => {
    exitCode = code ?? (signal ? -1 : null);
  });
  child.unref();

  const record: SiteRecord = { processId: started, startedAt: roundTripTimestamp(), bindingUrls, healthUrl, projectPath, outLog, errLog };
  await writeJsonFile(sitePidPath(workspacePath), record);

  try {
    await waitSiteReady(healthUrl, { timeoutSeconds, logPath: errLog, exited: () => exitCode });
  } catch (error) {
    if (exitCode === undefined) await killTree(started, { graceMs: 5000 });
    rmSync(sitePidPath(workspacePath), { force: true });
    throw error;
  }
  return getSiteStatus(workspacePath, { probeOrigin });
}

/**
 * Wait-SiteReady: polls the health endpoint every 2 s until it answers 200, failing fast when the site process exits
 * first. `exited` returns the exit code once the process is gone, undefined while it runs.
 */
export async function waitSiteReady(
  healthUrl: string,
  options: { timeoutSeconds?: number; logPath?: string; exited?: () => number | null | undefined; intervalMs?: number } = {},
): Promise<string> {
  const deadline = Date.now() + (options.timeoutSeconds ?? 300) * 1000;
  let lastProbeError = 'no probe attempted yet';
  for (;;) {
    const code = options.exited?.();
    if (code !== undefined) throw new Error(`The site process exited early with code ${code ?? ''}. See ${options.logPath ?? ''}.`);
    try {
      const response = await httpRequest(healthUrl, { timeoutMs: 5000 });
      if (response.status === 200) return healthUrl;
      lastProbeError = `Response status code does not indicate success: ${response.status}.`;
    } catch (error) {
      lastProbeError = error instanceof Error ? error.message : String(error);
    }
    if (Date.now() > deadline) {
      throw new Error(`The site at ${healthUrl} was not ready within ${options.timeoutSeconds ?? 300} seconds (last probe: ${lastProbeError}). See ${options.logPath ?? ''}.`);
    }
    await delay(options.intervalMs ?? 2000);
  }
}

// --------------------------------------------------------------------- stop ---

/** Stop-Site: kills the recorded site's process tree, frees its ports and removes the record. */
export async function stopSite(workspacePath: string): Promise<SiteStatusDetail> {
  const record = await readRecord(workspacePath);
  const info = await readInfo(workspacePath);
  const projectPath = text(record?.projectPath) || text(info.projectPath);
  const bindingUrls = text(record?.bindingUrls) || text(info.bindingUrls);
  const pid = Number(record?.processId ?? 0) || 0;
  let stopped = false;
  if (pid > 0 && isProcessAlive(pid) && isSiteImage(await processImageName(pid), projectPath || 'dotnet')) {
    // dotnet run starts the actual host as a child; the whole tree goes.
    await killTree(pid, { graceMs: 10_000 });
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline && isProcessAlive(pid)) await delay(200);
    stopped = true;
  }
  if (record) rmSync(sitePidPath(workspacePath), { force: true });
  if (bindingUrls && projectPath && (await freePorts(bindingPorts(bindingUrls), projectPath)).length > 0) stopped = true;
  return {
    running: false,
    pid: null,
    url: bindingUrls ? bindingUrls.split(';')[0] : null,
    healthy: false,
    healthUrl: text(record?.healthUrl) || null,
    bindingUrls: bindingUrls || null,
    outLog: text(record?.outLog) || null,
    errLog: text(record?.errLog) || null,
    stopped,
  };
}

// ------------------------------------------------------------------ restart ---

/**
 * Restart-Site: stop, rebuild the solution, start - the only sanctioned way to pick up a code change, because a
 * running site holds the build output open.
 */
export async function restartSite(workspacePath: string, options: RestartSiteOptions = {}): Promise<SiteStatusDetail> {
  await stopSite(workspacePath);
  if (!options.noBuild) {
    const info = await readInfo(workspacePath);
    const solutionPath = options.solutionPath ?? text(info.solutionPath);
    if (!solutionPath) throw new Error('Cannot rebuild: no solutionPath given and none recorded in workspace-info.json.');
    const build = await runNative('dotnet', ['build', solutionPath], {
      cwd: workspacePath,
      logFile: path.join(workspacePath, '.harness', 'restart-build.log'),
    });
    if (build.exitCode !== 0) throw new Error(`dotnet build ${solutionPath} failed with exit code ${build.exitCode}. See ${build.logPath}.`);
  }
  return startSite(workspacePath, options);
}

/** The SiteControl seam of src/pipeline/contracts.ts. */
export const siteControl: SiteControl = {
  startSite: (workspacePath, options) => startSite(workspacePath, options),
  stopSite: (workspacePath) => stopSite(workspacePath),
  restartSite: (workspacePath, options) => restartSite(workspacePath, options),
  getSiteStatus: (workspacePath) => getSiteStatus(workspacePath),
};

/** Whether a workspace has a site record (a site was started and not stopped through the harness). */
export function hasSiteRecord(workspacePath: string): boolean {
  return existsSync(sitePidPath(workspacePath));
}
