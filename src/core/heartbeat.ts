// The heartbeat (runs/<runId>/heartbeat.jsonl): a line every interval while a run is going, so a hung run is visible
// from outside, and the system-awake request for as long as it beats. Port of Start-Heartbeat/Stop-Heartbeat.
//
// The POC ticked on a thread job; here it is a timer in the orchestrator's event loop. Every long wait in the harness
// is asynchronous (child processes, HTTP probes), so a silent heartbeat still means the orchestrator itself is stuck.
import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';

import { requestSystemAwake, type AwakeHandle } from '../platform/awake.ts';
import { roundTripTimestamp } from './journal.ts';

export interface HeartbeatLine {
  at: string;
  label: string;
  /** Resident set of the orchestrator in MB, one decimal (the POC's working set). */
  workingSetMb: number;
}

export interface HeartbeatOptions {
  /** 5 to 600, default 30, as in the POC. */
  intervalSeconds?: number;
  /** Written on every line so a reader knows what the run was doing; the POC passed the run id. */
  label?: string;
  /** Hold a system-awake request while beating. Default true; tests turn it off. */
  keepAwake?: boolean;
}

export interface Heartbeat {
  readonly path: string;
  readonly awake: AwakeHandle | null;
}

let active: { heartbeat: Heartbeat; timer: NodeJS.Timeout } | null = null;

export function getHeartbeatPath(runPath: string): string {
  return path.join(runPath, 'heartbeat.jsonl');
}

/** Starts the ticker, writing the first line at once. A second call while one is running returns the running one. */
export function startHeartbeat(runPath: string, options: HeartbeatOptions = {}): Heartbeat {
  if (active) return active.heartbeat;
  const intervalSeconds = options.intervalSeconds ?? 30;
  if (!Number.isInteger(intervalSeconds) || intervalSeconds < 5 || intervalSeconds > 600) {
    throw new RangeError(`heartbeat interval must be 5-600 seconds, got ${intervalSeconds}`);
  }
  const label = options.label ?? 'run';
  mkdirSync(runPath, { recursive: true });
  const file = getHeartbeatPath(runPath);
  const beat = () => {
    const line: HeartbeatLine = {
      at: roundTripTimestamp(),
      label,
      workingSetMb: Math.round(process.memoryUsage.rss() / (1024 * 1024) * 10) / 10,
    };
    try {
      appendFileSync(file, `${JSON.stringify(line)}\n`, 'utf8');
    } catch {
      // A missing beat is the signal; the run must not die because its run folder went away.
    }
  };
  const heartbeat: Heartbeat = { path: file, awake: options.keepAwake === false ? null : requestSystemAwake() };
  beat();
  // Unref'd: a run that forgot Stop-Heartbeat still exits.
  const timer = setInterval(beat, intervalSeconds * 1000).unref();
  active = { heartbeat, timer };
  return heartbeat;
}

/** Stops the ticker and releases the awake request; false when none was running. Call before deleting the run folder. */
export function stopHeartbeat(): boolean {
  if (!active) return false;
  clearInterval(active.timer);
  active.heartbeat.awake?.release();
  active = null;
  return true;
}
