// Keeps the machine (and display) from idle-sleeping while a run is going. koukovistas run 3: the laptop went into
// Modern Standby under the ingest and a Claude session's stream died for four hours.
//
// The POC called SetThreadExecutionState(ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED) from its heartbeat every 30 s,
// which only resets the idle timer. Node cannot call kernel32, so a hidden Windows PowerShell child sets the
// ES_CONTINUOUS form once and holds it while it waits on the harness PID: the request lasts exactly as long as the
// harness, even if it is killed without releasing. macOS has the same shape built in: `caffeinate -dims -w <pid>`.
import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';

export interface AwakeHandle {
  /** Resolves true once the OS accepted the request, false when it refused or there is no mechanism here. */
  readonly accepted: Promise<boolean>;
  /** The helper process holding the request, when there is one. */
  readonly pid: number | undefined;
  /** Drops the request; safe to call more than once. */
  release(): void;
}

// ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED. The display flag matters: on a Modern Standby laptop the
// screen turning off is what starts standby. Written as decimal: 0x80000003 is a negative Int32 literal in PS 5.1.
const ES_FLAGS = 2147483651;

function windowsScript(pid: number): string {
  return [
    "$ErrorActionPreference = 'Stop'",
    `Add-Type -Namespace KfbAwake -Name Power -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint esFlags);'`,
    `$ok = [KfbAwake.Power]::SetThreadExecutionState([uint32]${ES_FLAGS}) -ne 0`,
    "[Console]::Out.WriteLine([int]$ok); [Console]::Out.Flush()",
    // The flag belongs to this thread; it holds until the harness exits and this process with it.
    `try { Wait-Process -Id ${pid} } catch { }`,
  ].join('\n');
}

function windowsPowerShell(): string {
  const root = process.env.SystemRoot ?? process.env.windir ?? 'C:\\Windows';
  return path.win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

const NOOP: AwakeHandle = { accepted: Promise.resolve(false), pid: undefined, release: () => {} };

/** Request-SystemAwake for as long as process `pid` (default: this one) lives, or until the handle is released. */
export function requestSystemAwake(pid: number = process.pid, platform: NodeJS.Platform = process.platform): AwakeHandle {
  let child: ChildProcess;
  let accepted: Promise<boolean>;
  if (platform === 'win32') {
    const encoded = Buffer.from(windowsScript(pid), 'utf16le').toString('base64');
    child = spawn(windowsPowerShell(), ['-NoLogo', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded], {
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    });
    accepted = new Promise<boolean>((resolve) => {
      let text = '';
      const stdout = child.stdout!;
      stdout.setEncoding('utf8');
      stdout.on('data', (chunk: string) => {
        text += chunk;
        if (!text.includes('\n')) return;
        resolve(text.trim().startsWith('1'));
        // One line is all it ever writes; stop reading so the pipe does not hold the event loop open.
        stdout.destroy();
      });
      child.once('error', () => resolve(false));
      child.once('exit', () => resolve(false));
    });
  } else if (platform === 'darwin') {
    child = spawn('caffeinate', ['-dims', '-w', String(pid)], { stdio: 'ignore' });
    accepted = new Promise<boolean>((resolve) => {
      child.once('spawn', () => resolve(true));
      child.once('error', () => resolve(false));
    });
  } else {
    return NOOP;
  }
  // The helper must never keep the harness alive; it ends with the harness anyway.
  child.unref();
  let released = false;
  return {
    accepted,
    pid: child.pid,
    release() {
      if (released) return;
      released = true;
      if (child.exitCode === null && child.signalCode === null) child.kill();
    },
  };
}
