// Runs native tools (dotnet, git, npm, node, claude mcp list) the way the POC's Invoke-NativeCommand and
// Assert-LastExitCode did, and kills process trees.
//
// Output goes to files, never to pipes: a grandchild (an MCP server, a dotnet build node, a Kestrel host) inherits
// the child's stdout/stderr and can hold a pipe open long after the tree was killed, which is why the POC had to
// bound its stderr drain (claude.psm1). A file handle has no reader to block.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { appendFileSync, closeSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { constants as osConstants } from 'node:os';
import path from 'node:path';

import { nativeCommand } from '../platform/exe.ts';

export interface RunNativeOptions {
  cwd: string;
  /** Receives `# <command line>`, `# cwd: <dir>`, stdout (written live) and then stderr, as the POC's log did. */
  logFile: string;
  /** Extra variables for the child only, merged over process.env. */
  env?: Record<string, string>;
  /** Default 60 minutes, the POC's default. */
  timeoutMs?: number;
  /** POSIX only: how long the tree gets between SIGTERM and SIGKILL on a timeout. Default 10 s. */
  killGraceMs?: number;
  /**
   * Values (generated secrets passed on the command line) replaced by `***` in the log, the returned command and the
   * returned output. The live log carries the tool's own output until the run ends; the header never has them.
   */
  redact?: readonly (string | null | undefined)[];
}

export interface RunNativeResult {
  command: string;
  /** 124 on a timeout, as in the POC; 128 + signal number when a POSIX child died of a signal. */
  exitCode: number;
  timedOut: boolean;
  logPath: string;
  seconds: number;
  stdout: string;
  stderr: string;
}

export class NativeCommandError extends Error {
  readonly exitCode: number;
  constructor(exitCode: number, hint: string) {
    super(`Command failed with exit code ${exitCode}: ${hint}`);
    this.exitCode = exitCode;
  }
}

/** Assert-LastExitCode: throws when the run exited non-zero, naming the command for diagnosis. */
export function assertExitCode(result: Pick<RunNativeResult, 'exitCode' | 'command'>, hint: string = result.command): void {
  if (result.exitCode !== 0) throw new NativeCommandError(result.exitCode, hint);
}

const isWindows = process.platform === 'win32';

// Children still running when the orchestrator exits (Ctrl+C, an uncaught error). POSIX children lead their own
// process group, so the terminal's SIGINT does not reach them; they are killed here instead.
const liveChildren = new Set<number>();
let exitHookInstalled = false;

/** Registers a child the exit hook kills if the orchestrator exits while it runs; untrackChild once it is gone. */
export function trackChild(pid: number): void {
  liveChildren.add(pid);
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  process.once('exit', () => {
    for (const childPid of liveChildren) killTreeSync(childPid);
  });
}

export function untrackChild(pid: number): void {
  liveChildren.delete(pid);
}

/** Last-resort synchronous kill for the exit hook: no grace period. */
function killTreeSync(pid: number): void {
  try {
    if (isWindows) spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    else process.kill(-pid, 'SIGKILL');
  } catch {
    // Already gone.
  }
}

/** Whether a process (or, with a negative id on POSIX, a process group) still exists. */
export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Kills a process and everything it started. Windows: `taskkill /T /F`, which walks the parent chain, so call it while
 * the root is still alive. POSIX: the root must have been spawned with `detached: true` (runNative does) so it leads
 * a process group; the group gets SIGTERM, then SIGKILL after `graceMs` if anything in it is still alive. A root that
 * is not a group leader is signalled alone.
 */
export async function killTree(pid: number, options: { graceMs?: number } = {}): Promise<void> {
  const graceMs = options.graceMs ?? 10_000;
  if (isWindows) {
    await new Promise<void>((resolve) => {
      const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
      killer.once('error', () => resolve());
      killer.once('exit', () => resolve());
    });
    return;
  }
  let target = -pid;
  try {
    process.kill(target, 'SIGTERM');
  } catch {
    target = pid;
    try {
      process.kill(target, 'SIGTERM');
    } catch {
      return;
    }
  }
  const deadline = Date.now() + graceMs;
  while (Date.now() < deadline) {
    if (!isProcessAlive(target)) return;
    await delay(100);
  }
  try {
    process.kill(target, 'SIGKILL');
  } catch {
    // Exited between the last probe and the kill.
  }
}

/** `base` (process.env) with `extra` on top; on Windows a key replaces any differently-cased duplicate (Path vs PATH). */
export function mergeEnv(
  extra: Record<string, string> | undefined,
  base: Record<string, string | undefined> = process.env,
): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...base };
  for (const [key, value] of Object.entries(extra ?? {})) {
    if (isWindows) {
      for (const existing of Object.keys(env)) if (existing.toUpperCase() === key.toUpperCase()) delete env[existing];
    }
    env[key] = value;
  }
  return env;
}

/**
 * Invoke-NativeCommand: runs a tool in a directory with a timeout and returns its exit code, timing and output.
 * The tool is resolved on the child's PATH (so a .cmd shim works on Windows); stdout streams into the log file while
 * the tool runs and stderr is appended after it, so a long dotnet build can be watched.
 */
export async function runNative(command: string, args: readonly string[], options: RunNativeOptions): Promise<RunNativeResult> {
  const env = mergeEnv(options.env);
  const native = nativeCommand(command, args, env);
  const secrets = (options.redact ?? []).filter((value): value is string => typeof value === 'string' && value.length > 0);
  const redact = (text: string) => secrets.reduce((current, secret) => current.split(secret).join('***'), text);
  const commandLine = redact([command, ...args].join(' '));
  mkdirSync(path.dirname(options.logFile), { recursive: true });
  const header = `# ${commandLine}\n# cwd: ${options.cwd}\n`;
  writeFileSync(options.logFile, header, 'utf8');
  const stderrFile = `${options.logFile}.stderr.tmp`;

  const stdoutFd = openSync(options.logFile, 'a');
  const stderrFd = openSync(stderrFile, 'w');
  const started = performance.now();
  let child: ChildProcess;
  try {
    child = spawn(native.file, native.args, {
      cwd: options.cwd,
      env,
      stdio: ['ignore', stdoutFd, stderrFd],
      windowsHide: true,
      windowsVerbatimArguments: native.windowsVerbatimArguments,
      // POSIX: its own process group, so killTree reaches every descendant. Windows: no (DETACHED_PROCESS would drop
      // the console and make console grandchildren open windows); taskkill /T finds the tree by parent PID.
      detached: !isWindows,
    });
  } finally {
    // The child holds its own duplicates; ours would only keep the files locked on Windows.
    closeSync(stdoutFd);
    closeSync(stderrFd);
  }

  let killing: Promise<void> | undefined;
  let outcome: { code: number | null; signal: NodeJS.Signals | null };
  try {
    outcome = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (child.pid !== undefined) killing = killTree(child.pid, { graceMs: options.killGraceMs });
      }, options.timeoutMs ?? 60 * 60_000);
      if (child.pid !== undefined) trackChild(child.pid);
      child.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.once('exit', (code, signal) => {
        clearTimeout(timer);
        resolve({ code, signal });
      });
    });
    // The root can die of the SIGTERM while a descendant ignores it; return only once the whole tree is gone.
    await killing;
  } catch (error) {
    rmSync(stderrFile, { force: true });
    throw error;
  } finally {
    if (child.pid !== undefined) untrackChild(child.pid);
  }
  const seconds = Math.round((performance.now() - started) / 100) / 10;

  const stdout = redact(readFileSync(options.logFile, 'utf8').slice(header.length));
  const stderr = redact(readFileSync(stderrFile, 'utf8'));
  rmSync(stderrFile, { force: true });
  if (secrets.length > 0) writeFileSync(options.logFile, header + stdout, 'utf8');
  if (stderr.length > 0) appendFileSync(options.logFile, `\n${stderr}`, 'utf8');
  const timedOut = killing !== undefined;

  const signalExit = outcome.signal ? 128 + (osConstants.signals[outcome.signal] ?? 0) : 1;
  return {
    command: commandLine,
    exitCode: timedOut ? 124 : (outcome.code ?? signalExit),
    timedOut,
    logPath: options.logFile,
    seconds,
    stdout,
    stderr,
  };
}

