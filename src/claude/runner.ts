// Runs Claude Code headless: the prompt on stdin, stdout and stderr into evidence files, an idle watchdog (no new
// stdout line for N minutes) and a wall-clock timeout that both kill the process tree. Port of Invoke-ClaudeHeadless,
// Copy-SessionTranscript and the process half of Get-ClaudeVersion in the POC's scripts/modules/claude.psm1;
// result.ts and classify.ts read what a run left behind.
//
// Where this differs from the POC, on purpose (parity/KNOWN-POC-DIFFERENCES.md D-07, D-08):
// - stdout and stderr are the child's own file handles, never a pipe this process reads. The POC read stdout through
//   a pipe and ended the run at its EOF, so a descendant that inherited the pipe could keep a finished run waiting for
//   a watchdog, and stderr needed a bounded drain. Here the run ends when the claude process exits; the stdout file is
//   tailed line by line to count lines and rate-limit events and to feed the idle watchdog, and stderr is read back
//   from its file. Lines keep the child's own line endings (the POC rewrote them with CRLF on Windows).
// - The prompt is written as UTF-8. The POC's Process.StandardInput used the console input code page (437 on a default
//   Windows console), so Claude received em dashes as '-', 'é' as U+FFFD and arrows as U+001A.
// - The wall-clock deadline is checked on every poll. The POC checked it only after two seconds without a line, so a
//   session that kept streaming could overrun its timeout until the next quiet moment.
// - CLAUDECODE and every CLAUDE_CODE_* variable are removed from the child's environment (they are inherited when the
//   harness is started from inside a Claude Code session, and mark the child as nested in that session). A variable
//   passed explicitly in `env` is kept, so a deliberate CLAUDE_CODE_* setting must be passed that way.
// - The transcript is looked up under CLAUDE_CONFIG_DIR when it is set (the POC always used ~/.claude).
//
// Carried from the POC after the baseline (a1eabc3): time the machine spends asleep does not count against a timeout.
// A gap between two polls far longer than the poll interval is a suspended machine, so both deadlines move by it.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, closeSync, existsSync, openSync, readFileSync, readSync } from 'node:fs';
import { copyFile, mkdir, readdir, rm, stat } from 'node:fs/promises';
import { EOL, homedir, constants as osConstants, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { killTree, mergeEnv, runNative, trackChild, untrackChild } from '../core/proc.ts';
import { NET_SPACE, readTextFile } from '../core/text.ts';
import { findExecutable, getEnvValue, nativeCommand } from '../platform/exe.ts';
import { getTerminalStateClass, type TerminalStateClass } from './classify.ts';
import { getClaudeResult, getPermissionDenials, getRepeatedPermissionDenials, isFile, type OutputFormat, type ReadOptions } from './result.ts';
import { parseClaudeVersion } from './version.ts';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
/** The dry-run stand-in for the claude CLI. */
export const STUB_PATH = path.join(REPO_ROOT, 'stub', 'claude-stub.mjs');

const isWindows = process.platform === 'win32';
type Env = Record<string, string | undefined>;

const defaultWarn = (message: string) => console.warn(`WARNING: ${message}`);

// ---------------------------------------------------------------------------------------------------------------
// Which claude
// ---------------------------------------------------------------------------------------------------------------

export class ClaudeInCiError extends Error {
  constructor(command: readonly string[]) {
    super(`refusing to run '${command.join(' ')}' in CI: CI never runs the real Claude CLI (use the dry-run stub)`);
  }
}

export interface ClaudeCommandOptions {
  /** The command line standing in for `claude`, e.g. [process.execPath, STUB_PATH]. Wins over everything else. */
  command?: readonly string[];
  /** Run the bundled stub (stub/claude-stub.mjs) with this Node, as the POC's -DryRun did with its PowerShell stub. */
  dryRun?: boolean;
  /** Where KFB_CLAUDE_COMMAND and CI are read; default process.env. */
  hostEnv?: Env;
}

/** Splits a command line on whitespace; double quotes group (`"C:\Program Files\node.exe" stub.mjs`). */
export function splitCommandLine(text: string): string[] {
  const tokens: string[] = [];
  for (const match of text.matchAll(/"([^"]*)"|(\S+)/g)) tokens.push(match[1] ?? match[2]);
  return tokens;
}

/**
 * The argv prefix that runs Claude: `command`, else the stub for a dry run, else KFB_CLAUDE_COMMAND (e.g.
 * `node stub/claude-stub.mjs`), else `claude`. Relative paths in KFB_CLAUDE_COMMAND that name an existing file are made
 * absolute against this process's directory, since the child runs in the workspace.
 */
export function claudeCommand(options: ClaudeCommandOptions = {}): string[] {
  if (options.command && options.command.length > 0) return [...options.command];
  if (options.dryRun) return [process.execPath, STUB_PATH];
  const configured = getEnvValue(options.hostEnv ?? process.env, 'KFB_CLAUDE_COMMAND');
  if (configured && configured.trim()) {
    return splitCommandLine(configured).map((token, index) => {
      if (path.isAbsolute(token) || !(index > 0 || /[\\/]/.test(token))) return token;
      const resolved = path.resolve(token);
      return existsSync(resolved) ? resolved : token;
    });
  }
  return ['claude'];
}

/** Whether a command runs a Claude stub (stub/claude-stub.mjs or the POC's claude-stub.ps1) rather than the CLI. */
export function isStubCommand(command: readonly string[]): boolean {
  return command.some((token) => /^claude-stub\.(mjs|ps1)$/i.test(path.basename(token)));
}

/**
 * The warning callback for copySessionTranscript: silent when the session ran on a stub, which writes no transcript,
 * so a dry run does not warn once per session about something that cannot exist.
 */
export function transcriptWarning(options: ClaudeCommandOptions, warn: (message: string) => void): (message: string) => void {
  return isStubCommand(claudeCommand(options)) ? () => {} : warn;
}

/** Throws when running in CI (CI=true) and the command is not a stub. */
export function assertClaudeAllowed(command: readonly string[], env: Env = process.env): void {
  if (/^(true|1)$/i.test(getEnvValue(env, 'CI') ?? '') && !isStubCommand(command)) throw new ClaudeInCiError(command);
}

function isNestedSessionVariable(name: string): boolean {
  const key = isWindows ? name.toUpperCase() : name;
  return key === 'CLAUDECODE' || key.startsWith('CLAUDE_CODE_');
}

/**
 * The child's environment: `base` without CLAUDECODE and CLAUDE_CODE_* (see the header), then `extra` on top. Secrets
 * reach the child this way, never through this process's environment.
 */
export function claudeChildEnv(extra: Record<string, string> = {}, base: Env = process.env): Env {
  const filtered: Env = {};
  for (const [key, value] of Object.entries(base)) if (!isNestedSessionVariable(key)) filtered[key] = value;
  return mergeEnv(extra, filtered);
}

// ---------------------------------------------------------------------------------------------------------------
// Invoke-ClaudeHeadless
// ---------------------------------------------------------------------------------------------------------------

export interface ClaudeArgumentOptions {
  outputFormat?: OutputFormat | null;
  sessionId?: string | null;
  debugFile?: string | null;
}

/**
 * The full argument list: the caller's, then `--output-format <f>` (with the `--verbose` the CLI requires for
 * stream-json under --print), `--session-id <id>` and `--debug-file <path>`, each only when given.
 */
export function buildClaudeArguments(argumentList: readonly string[], options: ClaudeArgumentOptions = {}): string[] {
  const args = [...argumentList];
  if (options.outputFormat) {
    args.push('--output-format', options.outputFormat);
    if (options.outputFormat === 'stream-json') args.push('--verbose');
  }
  if (options.sessionId) args.push('--session-id', options.sessionId);
  if (options.debugFile) args.push('--debug-file', options.debugFile);
  return args;
}

export interface ClaudeRunOptions extends ClaudeCommandOptions {
  workspacePath: string;
  /** File whose content is written to the child's stdin. */
  promptFile: string;
  /** CLI arguments except --session-id, --output-format, --verbose and --debug-file. An empty element is a real value. */
  argumentList: readonly string[];
  /** Wall-clock limit; fractions are allowed (tests). */
  timeoutMinutes: number;
  /** Base name of the evidence files: <evidence>/<base>.out.jsonl and <base>.err.log. */
  outputBaseName: string;
  /** Directory for the evidence files, created when missing; default the workspace. */
  evidencePath?: string | null;
  /** Pre-assigned session id passed as --session-id; none when resuming. */
  sessionId?: string | null;
  /** Default 'json', as in the POC; the stage scripts pass 'stream-json'. */
  outputFormat?: OutputFormat | null;
  /** Kill the tree when no new stdout line arrives for this long. 0 = no watchdog. */
  idleTimeoutMinutes?: number;
  /** Variables for the child only (secrets, CLAUDE_STUB_*), on top of the filtered environment. */
  env?: Record<string, string>;
  /** --debug-file; its folder is created. */
  debugFile?: string | null;
  /** Receives the Write-Warning messages; default stderr with a 'WARNING: ' prefix. */
  warn?: (message: string) => void;
  /** How often the stdout file is tailed and the deadlines checked. Default 200 ms (the POC waited 2 s per read). */
  pollMs?: number;
  /** POSIX: grace between SIGTERM and SIGKILL when the tree is killed. Default 10 s. */
  killGraceMs?: number;
  /** A gap between two polls longer than this is a suspended machine, not session time. Default 60 s, as in the POC. */
  suspendGapMs?: number;
  /** Milliseconds since the epoch, for the deadlines; default Date.now (tests simulate a suspended machine). */
  clock?: () => number;
}

/** What Invoke-ClaudeHeadless returned. */
export interface ClaudeRun {
  startedAtUtc: Date;
  finishedAtUtc: Date;
  wallClockSeconds: number;
  /** The CLI's exit code; -1 on Windows (128 + signal on POSIX) when the harness killed the tree, as .NET reported. */
  exitCode: number;
  timedOut: boolean;
  idleTimedOut: boolean;
  stdOutPath: string;
  stdErrPath: string;
  stdErrText: string;
  debugFile: string | null;
  sessionId: string | null;
  outputFormat: OutputFormat | null;
  lineCount: number;
  rateLimitEventCount: number;
  /** Latest `resetsAt` (Unix seconds) of a rejected rate_limit_event, 0 when there was none. */
  rateLimitResetsAtUnix: number;
  /** Seconds the machine was asleep during the run; the timeouts moved by as much. */
  suspendedSeconds: number;
  /** `<command> <arguments joined by spaces>`, for logs. */
  command: string;
}

// -match is case-insensitive; \s is .NET's.
const RATE_LIMIT_EVENT = new RegExp(`"type"${NET_SPACE}*:${NET_SPACE}*"rate_limit_event"`, 'iu');
const RATE_LIMIT_RESET = new RegExp(`"status"${NET_SPACE}*:${NET_SPACE}*"rejected"[^}]*?"resetsAt"${NET_SPACE}*:${NET_SPACE}*([0-9]+)`, 'iu');

/** Waits for `promise` or `ms`, whichever comes first, without leaving a timer behind. */
async function waitAtMost(promise: Promise<unknown>, ms: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([promise, new Promise<void>((resolve) => (timer = setTimeout(resolve, ms)))]);
  } finally {
    clearTimeout(timer);
  }
}

/** Reads complete lines from a file another process is appending to. */
class LineTail {
  private readonly fd: number;
  private position = 0;
  private pending = Buffer.alloc(0);
  private readonly buffer = Buffer.alloc(64 * 1024);

  constructor(file: string) {
    this.fd = openSync(file, 'r');
  }

  /** The lines completed since the last call, without their line endings. */
  read(): string[] {
    const chunks: Buffer[] = [this.pending];
    for (;;) {
      const count = readSync(this.fd, this.buffer, 0, this.buffer.length, this.position);
      if (count === 0) break;
      this.position += count;
      chunks.push(Buffer.from(this.buffer.subarray(0, count)));
    }
    const data = Buffer.concat(chunks);
    const lines: string[] = [];
    let start = 0;
    for (let index = data.indexOf(0x0a); index !== -1; index = data.indexOf(0x0a, start)) {
      lines.push(data.toString('utf8', start, index).replace(/\r$/, ''));
      start = index + 1;
    }
    this.pending = data.subarray(start);
    return lines;
  }

  /** A last line without a line ending, as StreamReader.ReadLine returns it at the end of the stream. */
  rest(): string[] {
    const lines = this.read();
    if (this.pending.length > 0) lines.push(this.pending.toString('utf8').replace(/\r$/, ''));
    this.pending = Buffer.alloc(0);
    return lines;
  }

  close(): void {
    closeSync(this.fd);
  }
}

/**
 * Invoke-ClaudeHeadless: runs Claude Code (or the stub) in the workspace with the prompt on stdin, streaming stdout to
 * <base>.out.jsonl and stderr to <base>.err.log, and returns how it ended. It never throws for what the session did;
 * classify the run with getClaudeRunOutcome.
 */
export async function invokeClaudeHeadless(options: ClaudeRunOptions): Promise<ClaudeRun> {
  const warn = options.warn ?? defaultWarn;
  if (!(options.timeoutMinutes > 0)) throw new RangeError(`timeoutMinutes must be greater than 0, got ${options.timeoutMinutes}`);
  const idleTimeoutMinutes = options.idleTimeoutMinutes ?? 0;
  if (!(idleTimeoutMinutes >= 0)) throw new RangeError(`idleTimeoutMinutes must be 0 or more, got ${idleTimeoutMinutes}`);

  const evidenceDirectory = options.evidencePath ? path.resolve(options.evidencePath) : options.workspacePath;
  await mkdir(evidenceDirectory, { recursive: true });
  const stdOutPath = path.join(evidenceDirectory, `${options.outputBaseName}.out.jsonl`);
  const stdErrPath = path.join(evidenceDirectory, `${options.outputBaseName}.err.log`);
  const outputFormat = options.outputFormat === undefined ? 'json' : options.outputFormat;
  const sessionId = options.sessionId || null;
  const debugFile = options.debugFile || null;
  const args = buildClaudeArguments(options.argumentList, { outputFormat, sessionId, debugFile });
  if (debugFile) await mkdir(path.dirname(path.resolve(debugFile)), { recursive: true });

  const command = claudeCommand(options);
  assertClaudeAllowed(command, options.hostEnv ?? process.env);
  if (options.dryRun && !options.command && !isFile(STUB_PATH)) throw new Error(`Claude stub not found: ${STUB_PATH}`);
  const env = claudeChildEnv(options.env);
  const native = nativeCommand(command[0], [...command.slice(1), ...args], env);
  const prompt = await readTextFile(options.promptFile);

  const startedAtUtc = new Date();
  const started = performance.now();
  const stdoutFd = openSync(stdOutPath, 'w');
  const stderrFd = openSync(stdErrPath, 'w');
  let child: ReturnType<typeof spawn>;
  try {
    child = spawn(native.file, native.args, {
      cwd: options.workspacePath,
      env,
      stdio: ['pipe', stdoutFd, stderrFd],
      windowsHide: true,
      windowsVerbatimArguments: native.windowsVerbatimArguments,
      // POSIX: its own process group, so killTree reaches every descendant (see proc.ts).
      detached: !isWindows,
    });
  } finally {
    // The child holds its own duplicates.
    closeSync(stdoutFd);
    closeSync(stderrFd);
  }

  type Exit = { code: number | null; signal: NodeJS.Signals | null };
  const state: { exit: Exit | null } = { exit: null };
  const exited = new Promise<void>((resolve) => {
    child.once('exit', (code, signal) => {
      state.exit = { code, signal };
      resolve();
    });
    child.once('error', (error) => {
      warn(`Claude run '${options.outputBaseName}' could not start: ${error.message}`);
      state.exit ??= { code: -1, signal: null };
      resolve();
    });
  });
  if (child.pid !== undefined) trackChild(child.pid);

  // A child that exits before reading its stdin closes the pipe; that is not this run's failure.
  child.stdin?.on('error', () => {});
  child.stdin?.end(prompt, 'utf8');

  const clock = options.clock ?? Date.now;
  const suspendGapMs = options.suspendGapMs ?? 60_000;
  const timeoutMs = options.timeoutMinutes * 60_000;
  const idleMs = idleTimeoutMinutes * 60_000;
  let deadline = clock() + timeoutMs;
  let idleDeadline = idleMs > 0 ? clock() + idleMs : Number.POSITIVE_INFINITY;
  let lastTick = clock();
  let suspendedMs = 0;
  let timedOut = false;
  let idleTimedOut = false;
  let lineCount = 0;
  let rateLimitEventCount = 0;
  let rateLimitResetsAtUnix = 0;
  const take = (lines: string[]) => {
    for (const line of lines) {
      lineCount++;
      if (RATE_LIMIT_EVENT.test(line)) {
        rateLimitEventCount++;
        const reset = RATE_LIMIT_RESET.exec(line);
        if (reset) rateLimitResetsAtUnix = Math.max(rateLimitResetsAtUnix, Number(reset[1]));
      }
    }
    if (lines.length > 0 && idleMs > 0) idleDeadline = clock() + idleMs;
  };

  const tail = new LineTail(stdOutPath);
  const pollMs = options.pollMs ?? 200;
  let killed = false;
  try {
    try {
      while (state.exit === null) {
        await waitAtMost(exited, pollMs);
        take(tail.read());
        if (state.exit !== null) break;
        const now = clock();
        // agencysite fix1 was killed as a 90-minute timeout after a 12-hour lid-closed night, mid ci-store.
        const gap = now - lastTick;
        lastTick = now;
        if (gap > suspendGapMs) {
          deadline += gap;
          idleDeadline += gap;
          suspendedMs += gap;
          warn(`Claude run '${options.outputBaseName}' was suspended for ${Math.round(gap / 60_000)} minutes (machine asleep); its timeouts move by as much.`);
        }
        if (now > deadline) {
          timedOut = true;
          warn(`Claude run '${options.outputBaseName}' exceeded the ${options.timeoutMinutes}-minute timeout; killing the process tree.`);
          break;
        }
        if (now > idleDeadline) {
          idleTimedOut = true;
          warn(`Claude run '${options.outputBaseName}' produced no output for ${idleTimeoutMinutes} minutes; killing the process tree.`);
          break;
        }
      }
    } catch (error) {
      warn(`Reading Claude stdout for '${options.outputBaseName}' failed: ${(error as Error).message}`);
    } finally {
      // Claude spawns node/MCP children; kill the whole tree so nothing leaks, whatever ended the loop.
      if (state.exit === null && child.pid !== undefined) {
        killed = true;
        await killTree(child.pid, { graceMs: options.killGraceMs });
        await waitAtMost(exited, 30_000);
      }
    }
    take(tail.rest());
  } finally {
    tail.close();
    if (child.pid !== undefined) untrackChild(child.pid);
  }
  const wallClockSeconds = Math.round((performance.now() - started) / 100) / 10;

  // Set-Content wrote the captured text plus a line break; the text itself is returned without it.
  let stdErrText = '';
  try {
    stdErrText = readFileSync(stdErrPath, 'utf8');
    appendFileSync(stdErrPath, EOL, 'utf8');
  } catch (error) {
    stdErrText = `[stderr capture failed: ${(error as Error).message}]`;
  }

  const ended = state.exit;
  const signalExit = (signal: NodeJS.Signals | null) => (signal ? 128 + (osConstants.signals[signal] ?? 0) : -1);
  const exitCode = (killed && isWindows) || ended === null ? -1 : (ended.code ?? signalExit(ended.signal));

  return {
    startedAtUtc,
    finishedAtUtc: new Date(),
    wallClockSeconds,
    exitCode,
    timedOut,
    idleTimedOut,
    stdOutPath,
    stdErrPath,
    stdErrText,
    debugFile,
    sessionId,
    outputFormat,
    lineCount,
    rateLimitEventCount,
    rateLimitResetsAtUnix,
    suspendedSeconds: Math.round(suspendedMs / 1000),
    command: [command[0], ...command.slice(1), ...args].join(' '),
  };
}

export interface ClaudeRunOutcome {
  /** The result record, or null when the run left none (killed, crashed, unparsable). */
  claudeResult: unknown;
  permissionDenials: string[];
  repeatedPermissionDenials: string[];
  terminalStateClass: TerminalStateClass;
}

/**
 * How a run ended, as the stage scripts work it out right after Invoke-ClaudeHeadless: the result record, its
 * permission denials and the terminal-state class.
 */
export async function getClaudeRunOutcome(run: ClaudeRun, options: ReadOptions & { maxBudgetUsd?: number } = {}): Promise<ClaudeRunOutcome> {
  const claudeResult = await getClaudeResult(run.stdOutPath, run.outputFormat ?? 'json', options);
  const permissionDenials = getPermissionDenials(claudeResult);
  const repeatedPermissionDenials = getRepeatedPermissionDenials(permissionDenials);
  const terminalStateClass = getTerminalStateClass({
    exitCode: run.exitCode,
    timedOut: run.timedOut,
    idleTimedOut: run.idleTimedOut,
    claudeResult,
    stdErrText: run.stdErrText,
    maxBudgetUsd: options.maxBudgetUsd ?? 0,
    rateLimitEventCount: run.rateLimitEventCount,
    repeatedPermissionDenialCount: repeatedPermissionDenials.length,
  });
  return { claudeResult, permissionDenials, repeatedPermissionDenials, terminalStateClass };
}

// ---------------------------------------------------------------------------------------------------------------
// Copy-SessionTranscript, Get-ClaudeVersion
// ---------------------------------------------------------------------------------------------------------------

export interface TranscriptOptions {
  warn?: (message: string) => void;
  /** Where CLAUDE_CONFIG_DIR is read; default process.env. */
  env?: Env;
}

/** The folder Claude Code keeps session transcripts in: <CLAUDE_CONFIG_DIR or ~/.claude>/projects. */
export function claudeProjectsPath(env: Env = process.env): string {
  const configDir = getEnvValue(env, 'CLAUDE_CONFIG_DIR');
  return path.join(configDir ? configDir : path.join(homedir(), '.claude'), 'projects');
}

/**
 * Copy-SessionTranscript: copies <projects>/<any folder>/<sessionId>.jsonl into the evidence folder as
 * transcript.<sessionId>.jsonl and returns that path, or null (with a warning) when no transcript exists. Session ids
 * are GUIDs, so searching every project folder is unambiguous and the folder-name sanitising need not be known.
 */
export async function copySessionTranscript(destinationPath: string, sessionId: string, options: TranscriptOptions = {}): Promise<string | null> {
  const warn = options.warn ?? defaultWarn;
  const projectsPath = claudeProjectsPath(options.env);
  let folders: string[] = [];
  try {
    folders = (await readdir(projectsPath)).sort();
  } catch {
    // No projects folder yet.
  }
  let transcript: string | null = null;
  for (const folder of folders) {
    const directory = path.join(projectsPath, folder);
    try {
      if (!(await stat(directory)).isDirectory()) continue;
    } catch {
      continue;
    }
    const candidate = path.join(directory, `${sessionId}.jsonl`);
    if (isFile(candidate)) {
      transcript = candidate;
      break;
    }
  }
  if (!transcript) {
    warn(`Transcript for session ${sessionId} not found under ${projectsPath}.`);
    return null;
  }
  await mkdir(destinationPath, { recursive: true });
  const target = path.join(destinationPath, `transcript.${sessionId}.jsonl`);
  await copyFile(transcript, target);
  return target;
}

/**
 * Get-ClaudeVersion: `claude --version` with stderr folded in, e.g. '2.1.296 (Claude Code)'; null when the CLI is not
 * on PATH or exits non-zero.
 */
export async function getClaudeVersion(options: ClaudeCommandOptions = {}): Promise<string | null> {
  const command = claudeCommand(options);
  assertClaudeAllowed(command, options.hostEnv ?? process.env);
  if (!findExecutable(command[0])) return null;
  const logFile = path.join(tmpdir(), `kfb-claude-version-${randomUUID()}.log`);
  try {
    const result = await runNative(command[0], [...command.slice(1), '--version'], { cwd: tmpdir(), logFile, timeoutMs: 60_000 });
    if (result.exitCode !== 0) return null;
    const separator = result.stdout && result.stderr && !/\n$/.test(result.stdout) ? '\n' : '';
    return parseClaudeVersion(result.stdout + separator + result.stderr);
  } finally {
    await rm(logFile, { force: true });
  }
}
