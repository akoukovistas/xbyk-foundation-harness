// kfb build --detach / kfb resume --detach: starts the same command as a process that outlives the caller (an agent's
// tool call, its session, the terminal), logs to the run folder, and returns { runId, runDir, logPath, pid } at once.
//
// How the child is started, and why:
//
//   Windows  a one-shot scheduled task (schtasks /Create /XML, then schtasks /Run). The task runs as the signed-in user
//            (InteractiveToken, least privilege) and is started by the Task Scheduler service, so the child is neither
//            in the caller's process tree nor in its job object. That is what survives: on the POC machine a
//            Start-Process from a Claude Code tool call (2026-09-13) and a Windows update that ended the session
//            (2026-10-16) both killed the build with the session's tree, while one-shot scheduled tasks survived and
//            are how every long POC and kfb build since has been started. Node's `detached: true` only gives the child
//            a new console and process group; it stays in the caller's job, which an agent host closes with
//            kill-on-close. WMI Win32_Process.Create (the other launcher outside the tree) was denied (return code 2)
//            on the same machine. The task's action is a hidden Windows PowerShell 5.1 (present on every Windows) that
//            runs `node kfb.mjs __detached-run <spec>`, so no console window stays open (a hidden one flashes once).
//            The settings matter on a laptop: it starts and keeps running on battery and has no time limit. The
//            launcher deletes the task as soon as the child has started (deleting a task's registration does not stop
//            its running instance; checked on Windows 11 26200), so even a killed run leaves no task behind.
//            The child gets the user's login environment (Task Scheduler does not pass the caller's), plus the
//            variables in FORWARDED_ENV taken from the caller and written to the spec file. Nothing else is
//            persisted: a secret in the caller's environment never reaches the run folder.
//   POSIX    spawn with `detached: true`, which calls setsid(): the child leads a new session with no controlling
//            terminal, so neither the terminal's SIGHUP nor a kill of the caller's process group reaches it (the
//            effect of `setsid nohup`). stdin is closed and output goes to the log file, never to a pipe.
//
// KFB_DETACH_LAUNCHER=scheduled-task|spawn overrides the choice (spawn on Windows does not survive the caller's job;
// it exists for machines where Task Scheduler is disabled by policy).
//
// Files, all under <runDir>/detached/ (<base> = <command>-<UTC stamp>):
//   <base>.log         the child's stdout and stderr, interleaved, as the foreground command would print them
//   <base>.spec.json   what the launcher runs (argv, cwd, forwarded variables)
//   <base>.json        DetachRecord: pid and launcher pid once started, exit code and end time once finished
//   <base>.task.xml    Windows only: the scheduled task definition
import { spawn, spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync, writeSync } from 'node:fs';
import { userInfo } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { TOOL_ROOT } from '../core/runs-root.ts';

export const KFB_BIN = path.join(TOOL_ROOT, 'bin', 'kfb.mjs');

/** Internal command the launcher runs; not listed in kfb help. */
export const DETACHED_RUN_COMMAND = '__detached-run';

export type DetachLauncher = 'scheduled-task' | 'spawn';

/** Caller variables a Windows scheduled-task child gets on top of the user's login environment. */
export const FORWARDED_ENV = /^(KFB_.*|XBYK_.*|CLAUDE_STUB_.*|PATH|CI)$/i;

export interface DetachSpec {
  schemaVersion: 1;
  /** The kfb arguments of the child, e.g. ['build', '--brief', 'b', '--run-id', '...']. */
  argv: string[];
  cwd: string;
  /** Forwarded variables (scheduled-task launcher only; a spawned child inherits the caller's environment). */
  env: Record<string, string>;
  logPath: string;
  recordPath: string;
  launcher: DetachLauncher;
  /** The scheduled task to delete once the child exits; null for spawn. */
  taskName: string | null;
}

/** <base>.json: written by the launcher, so a caller and kfb status can find and check the child. */
export interface DetachRecord {
  schemaVersion: 1;
  kind: 'kfb-detach-record';
  launcher: DetachLauncher;
  taskName: string | null;
  argv: string[];
  logPath: string;
  /** The __detached-run process that waits for the child. */
  launcherPid: number | null;
  /** The kfb command doing the work. */
  pid: number | null;
  startedAt: string | null;
  endedAt: string | null;
  exitCode: number | null;
  error: string | null;
}

export class DetachError extends Error {}

const xml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const psQuote = (text: string) => `'${text.replace(/'/g, "''")}'`;

/** The scheduled task's action: hidden Windows PowerShell running node with the launcher command. */
export function windowsTaskAction(options: { nodePath: string; binPath: string; specPath: string; systemRoot?: string }): { command: string; arguments: string; script: string } {
  const script = `& ${psQuote(options.nodePath)} ${psQuote(options.binPath)} ${psQuote(DETACHED_RUN_COMMAND)} ${psQuote(options.specPath)}; exit $LASTEXITCODE`;
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  const systemRoot = options.systemRoot ?? 'C:\\Windows';
  return {
    command: path.win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    arguments: `-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -EncodedCommand ${encoded}`,
    script,
  };
}

/** The one-shot task definition (Task Scheduler schema 1.2): no trigger, started on demand, no time limit, battery-proof. */
export function scheduledTaskXml(options: { taskName: string; command: string; arguments: string; workingDirectory: string; userId: string; description: string }): string {
  return [
    '<?xml version="1.0" encoding="UTF-16"?>',
    '<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">',
    '  <RegistrationInfo>',
    `    <Description>${xml(options.description)}</Description>`,
    `    <URI>\\${xml(options.taskName)}</URI>`,
    '  </RegistrationInfo>',
    '  <Principals>',
    '    <Principal id="Author">',
    `      <UserId>${xml(options.userId)}</UserId>`,
    '      <LogonType>InteractiveToken</LogonType>',
    '      <RunLevel>LeastPrivilege</RunLevel>',
    '    </Principal>',
    '  </Principals>',
    '  <Settings>',
    '    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>',
    '    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>',
    '    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>',
    '    <AllowHardTerminate>true</AllowHardTerminate>',
    '    <StartWhenAvailable>false</StartWhenAvailable>',
    '    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>',
    '    <IdleSettings>',
    '      <StopOnIdleEnd>false</StopOnIdleEnd>',
    '      <RestartOnIdle>false</RestartOnIdle>',
    '    </IdleSettings>',
    '    <AllowStartOnDemand>true</AllowStartOnDemand>',
    '    <Enabled>true</Enabled>',
    '    <Hidden>false</Hidden>',
    '    <RunOnlyIfIdle>false</RunOnlyIfIdle>',
    '    <WakeToRun>false</WakeToRun>',
    '    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>',
    '    <Priority>5</Priority>',
    '  </Settings>',
    '  <Actions Context="Author">',
    '    <Exec>',
    `      <Command>${xml(options.command)}</Command>`,
    `      <Arguments>${xml(options.arguments)}</Arguments>`,
    `      <WorkingDirectory>${xml(options.workingDirectory)}</WorkingDirectory>`,
    '    </Exec>',
    '  </Actions>',
    '</Task>',
    '',
  ].join('\r\n');
}

/** POSIX (and the spawn fallback): node kfb.mjs __detached-run <spec> in a new session, stdio closed. */
export function spawnLaunch(options: { nodePath: string; binPath: string; specPath: string; cwd: string }): { command: string; args: string[]; spawnOptions: { detached: true; stdio: 'ignore'; cwd: string; windowsHide: true } } {
  return {
    command: options.nodePath,
    args: [options.binPath, DETACHED_RUN_COMMAND, options.specPath],
    spawnOptions: { detached: true, stdio: 'ignore', cwd: options.cwd, windowsHide: true },
  };
}

export function defaultLauncher(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): DetachLauncher {
  const forced = env.KFB_DETACH_LAUNCHER;
  if (forced === 'scheduled-task' || forced === 'spawn') return forced;
  if (forced) throw new DetachError(`KFB_DETACH_LAUNCHER must be scheduled-task or spawn (got '${forced}')`);
  return platform === 'win32' ? 'scheduled-task' : 'spawn';
}

function windowsUserId(env: NodeJS.ProcessEnv): string {
  if (env.USERDOMAIN && env.USERNAME) return `${env.USERDOMAIN}\\${env.USERNAME}`;
  return env.USERNAME || userInfo().username;
}

function stamp(now: Date): string {
  return now.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
}

export function readDetachRecord(file: string): DetachRecord | null {
  try {
    return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) as DetachRecord;
  } catch {
    return null;
  }
}

function writeDetachRecord(file: string, record: DetachRecord): void {
  writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`, 'utf8');
}

export interface DetachOptions {
  /** The run folder the child will write to (created here). */
  runDir: string;
  /** 'build', 'resume': names the files. */
  label: string;
  argv: string[];
  cwd?: string;
  launcher?: DetachLauncher;
  /** How long to wait for the child to record its pid; default 30 s. */
  startTimeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  now?: Date;
}

export interface DetachResult {
  launcher: DetachLauncher;
  taskName: string | null;
  logPath: string;
  recordPath: string;
  specPath: string;
  pid: number;
  launcherPid: number;
}

function schtasks(args: string[]): { status: number; output: string } {
  const run = spawnSync('schtasks.exe', args, { encoding: 'utf8', windowsHide: true });
  return { status: run.status ?? -1, output: `${run.stdout ?? ''}${run.stderr ?? ''}${run.error ? String(run.error) : ''}`.trim() };
}

/** Starts argv detached (see the header) and waits until the child has recorded its pid. */
export async function launchDetached(options: DetachOptions): Promise<DetachResult> {
  const env = options.env ?? process.env;
  const launcher = options.launcher ?? defaultLauncher(process.platform, env);
  const now = options.now ?? new Date();
  const dir = path.join(options.runDir, 'detached');
  mkdirSync(dir, { recursive: true });
  const base = path.join(dir, `${options.label}-${stamp(now)}`);
  const logPath = `${base}.log`;
  const recordPath = `${base}.json`;
  const specPath = `${base}.spec.json`;
  const taskName = launcher === 'scheduled-task' ? `kfb-${path.basename(options.runDir)}-${options.label}-${stamp(now)}` : null;
  const forwarded = launcher === 'scheduled-task'
    ? Object.fromEntries(Object.entries(env).filter((e): e is [string, string] => FORWARDED_ENV.test(e[0]) && typeof e[1] === 'string'))
    : {};
  const spec: DetachSpec = { schemaVersion: 1, argv: options.argv, cwd: path.resolve(options.cwd ?? process.cwd()), env: forwarded, logPath, recordPath, launcher, taskName };
  writeFileSync(specPath, `${JSON.stringify(spec, null, 2)}\n`, 'utf8');
  writeDetachRecord(recordPath, {
    schemaVersion: 1, kind: 'kfb-detach-record', launcher, taskName, argv: options.argv, logPath,
    launcherPid: null, pid: null, startedAt: null, endedAt: null, exitCode: null, error: null,
  });

  if (launcher === 'scheduled-task') {
    if (process.platform !== 'win32') throw new DetachError('the scheduled-task launcher is Windows only');
    const action = windowsTaskAction({ nodePath: process.execPath, binPath: KFB_BIN, specPath, systemRoot: env.SystemRoot ?? env.SYSTEMROOT });
    const xmlPath = `${base}.task.xml`;
    const definition = scheduledTaskXml({
      taskName: taskName!, command: action.command, arguments: action.arguments, workingDirectory: spec.cwd, userId: windowsUserId(env),
      description: `kfb ${options.argv[0] ?? ''} for ${path.basename(options.runDir)} (one-shot; kfb deletes it once the command has started)`,
    });
    writeFileSync(xmlPath, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(definition, 'utf16le')]));
    const created = schtasks(['/Create', '/TN', taskName!, '/XML', xmlPath, '/F']);
    if (created.status !== 0) throw new DetachError(`schtasks /Create failed (${created.status}): ${created.output}`);
    const started = schtasks(['/Run', '/TN', taskName!]);
    if (started.status !== 0) {
      schtasks(['/Delete', '/TN', taskName!, '/F']);
      throw new DetachError(`schtasks /Run failed (${started.status}): ${started.output}`);
    }
  } else {
    const launch = spawnLaunch({ nodePath: process.execPath, binPath: KFB_BIN, specPath, cwd: spec.cwd });
    const child = spawn(launch.command, launch.args, { ...launch.spawnOptions, env: { ...env } });
    child.on('error', () => {});
    child.unref();
  }

  const deadline = Date.now() + (options.startTimeoutMs ?? 30_000);
  while (Date.now() < deadline) {
    const record = readDetachRecord(recordPath);
    if (record?.error) throw new DetachError(`the detached command could not start: ${record.error}`);
    if (record?.pid && record.launcherPid) return { launcher, taskName, logPath, recordPath, specPath, pid: record.pid, launcherPid: record.launcherPid };
    await delay(200);
  }
  // Never leave a task that could still start later behind a reported failure.
  if (taskName) {
    schtasks(['/End', '/TN', taskName]);
    schtasks(['/Delete', '/TN', taskName, '/F']);
  }
  throw new DetachError(`the detached command did not start within ${Math.round((options.startTimeoutMs ?? 30_000) / 1000)} s (see ${recordPath})`);
}

/** Variables a kfb child never inherits from an agent host (AGENTS.md: CLAUDECODE, CLAUDE_CODE_*). */
const HOST_ONLY_ENV = /^(CLAUDECODE|CLAUDE_CODE_.*)$/i;

/**
 * kfb __detached-run <spec>: the launcher's side. Starts the kfb command with its output in the log, records the pid,
 * waits, records the exit code, deletes its scheduled task, and exits with the command's code.
 */
export async function detachedRunCommand(args: string[]): Promise<number> {
  const specPath = args[0];
  if (!specPath || !existsSync(specPath)) {
    console.error(`kfb ${DETACHED_RUN_COMMAND}: spec file not found: ${specPath ?? '(none)'}`);
    return 2;
  }
  const spec = JSON.parse(readFileSync(specPath, 'utf8').replace(/^\uFEFF/, '')) as DetachSpec;
  const record: DetachRecord = readDetachRecord(spec.recordPath) ?? {
    schemaVersion: 1, kind: 'kfb-detach-record', launcher: spec.launcher, taskName: spec.taskName, argv: spec.argv, logPath: spec.logPath,
    launcherPid: null, pid: null, startedAt: null, endedAt: null, exitCode: null, error: null,
  };
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries({ ...process.env, ...spec.env })) if (!HOST_ONLY_ENV.test(name)) env[name] = value;
  mkdirSync(path.dirname(spec.logPath), { recursive: true });
  const fd = openSync(spec.logPath, 'a');
  writeSync(fd, `# kfb ${spec.argv.join(' ')}\n# cwd: ${spec.cwd}\n# detached via ${spec.launcher} at ${new Date().toISOString()}\n`);
  const exitCode = await new Promise<number>((resolve) => {
    const child = spawn(process.execPath, [KFB_BIN, ...spec.argv], { cwd: spec.cwd, env, stdio: ['ignore', fd, fd], windowsHide: true });
    child.once('error', (error) => {
      writeDetachRecord(spec.recordPath, { ...record, launcherPid: process.pid, error: error.message, endedAt: new Date().toISOString(), exitCode: 2 });
      resolve(2);
    });
    child.once('spawn', () => {
      Object.assign(record, { launcherPid: process.pid, pid: child.pid ?? null, startedAt: new Date().toISOString() });
      writeDetachRecord(spec.recordPath, record);
      // One-shot: the registration goes now; its running instance (this process) is not affected.
      if (spec.taskName) schtasks(['/Delete', '/TN', spec.taskName, '/F']);
    });
    child.once('exit', (code, signal) => {
      const finished = code ?? (signal ? 128 : 2);
      writeDetachRecord(spec.recordPath, { ...record, endedAt: new Date().toISOString(), exitCode: finished });
      resolve(finished);
    });
  });
  writeSync(fd, `# exit ${exitCode} at ${new Date().toISOString()}\n`);
  closeSync(fd);
  return exitCode;
}
