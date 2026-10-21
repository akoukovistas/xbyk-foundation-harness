// kfb status: summarises a run (src/status/status.ts) and optionally follows it. Output contract in STATUS_USAGE.
import { closeSync, existsSync, openSync, readSync, statSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';

import { getJournalPath } from '../../core/journal.ts';
import { psString } from '../../core/json.ts';
import { isRunDir, latestRunDir, resolveRunsRoot } from '../../core/runs-root.ts';
import { formatRunStatus, summariseRun, type RunStatus, type StatusOptions } from '../../status/status.ts';
import { readWorkspaceInfo, workspaceInfoPath } from '../../workspace/info.ts';

export const STATUS_USAGE = `Usage:
  kfb status [<runDir> | <workspace> | --latest] [--runs-root <dir>] [--json] [--follow] [--stale-minutes <n>]
             [--interval-seconds <n>]

Summarises a build run from the files it writes (run.json, run-journal.jsonl, heartbeat.jsonl, detached/*.json); it
never writes into the run. With no folder (or --latest) it takes the most recently active run under the runs root
(--runs-root, KFB_RUNS_ROOT, <tool>/runs in a git checkout, else the per-user data folder). A workspace resolves to its
workspace-info.json runPath.

  --json              One JSON object on stdout:
                        { "schemaVersion": 1, "kind": "kfb-status", "runId", "runDir",
                          "state": "running"|"interrupted"|"pass"|"fail"|"error", "projectName", "dryRun",
                          "workspacePath", "createdAt", "segments", "failureReason",
                          "current": { "stageId", "workPackageIds": [], "activity" },
                          "stages": [ { "stageId", "outcome", "fixAttempts", "costUsd",
                                        "gates": { "firstPass": [ { "gate", "passed", "blockerCount", "skipped" } ],
                                                   "lastPass": [ ... ], "passes" },
                                        "judges": [ { "kind", "attempt", "verdict", "blockerCount", "running" } ],
                                        "workPackages": [ { "id", "outcome", "attempts", "costUsd" } ] } ],
                          "rateLimitWaits": [ { "stageId", "workPackageId", "reason", "at", "backoffMinutes",
                                                "resumesAt", "active" } ],
                          "spentUsdNotional", "lastEvent": { "at", "event", "stageId", "workPackageId" } | null,
                          "heartbeat": { "lastAt", "ageSeconds", "stale" },
                          "process": { "pid", "alive", "source": "journal"|"detach-record"|null },
                          "detached": { "logPath", "recordPath", "pid", "exitCode", "endedAt" } | null,
                          "buildResult", "report", "exitCode", "error" }
                      On an error: { "schemaVersion": 1, "kind": "kfb-status", "exitCode": 2, "error": "..." }.
  --follow            Stream JSON lines until the run ends: first a kfb-status object, then every journal event as
                      the run writes it (the journal's own JSON, one per line, each with "event"), then a final
                      kfb-status object. Ends at run-end, or when the run is found interrupted (dead process).
  --stale-minutes <n> Heartbeat age that counts as stale (default 5; it beats every 30 s)
  --interval-seconds <n>  --follow polling interval (default 2)

state: running (no run-end; fresh heartbeat or live process), interrupted (no run-end, stale heartbeat, no live
process: continue with kfb resume <workspace>), pass | fail | error (the latest segment's run-end). A resume appends
a new segment to the same journal; spentUsdNotional sums every segment's session costs (a list-price estimate).

Exit codes: without --follow 0 a status was reported (whatever the state), 2 no run found or unreadable.
With --follow 0 the run ended pass, 1 it ended fail or error or was interrupted, 2 no run found or unreadable.`;

export interface StatusCommandIo {
  out?: (line: string) => void;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  isAlive?: StatusOptions['isAlive'];
}

/** The run folder for a status argument: a run folder, a workspace (its runPath), or the latest under the runs root. */
export async function resolveStatusTarget(target: string | undefined, runsRoot?: string): Promise<string> {
  if (target) {
    const dir = path.resolve(target);
    if (!existsSync(dir)) throw new Error(`no such folder: ${dir}`);
    if (existsSync(workspaceInfoPath(dir)) && !isRunDir(dir)) {
      const runPath = psString((await readWorkspaceInfo(dir)).runPath);
      if (!runPath) throw new Error(`the workspace has no runPath in workspace-info.json: ${dir}`);
      if (!existsSync(runPath)) throw new Error(`the workspace's run folder is gone: ${runPath}`);
      return path.resolve(runPath);
    }
    return dir;
  }
  const root = resolveRunsRoot({ runsRoot });
  const latest = latestRunDir(root.path);
  if (!latest) throw new Error(`no run under ${root.path} (runs root from ${root.source})`);
  return latest;
}

/** Reads journal lines appended after `offset`; returns them and the new offset (a partial last line waits). */
function readNewLines(file: string, offset: number): { lines: string[]; offset: number } {
  if (!existsSync(file)) return { lines: [], offset };
  const size = statSync(file).size;
  if (size <= offset) return { lines: [], offset: size < offset ? 0 : offset };
  const buffer = Buffer.alloc(size - offset);
  const fd = openSync(file, 'r');
  try {
    readSync(fd, buffer, 0, buffer.length, offset);
  } finally {
    closeSync(fd);
  }
  const text = buffer.toString('utf8');
  const end = text.lastIndexOf('\n');
  if (end < 0) return { lines: [], offset };
  return { lines: text.slice(0, end).split(/\r?\n/).filter((l) => l.trim()), offset: offset + Buffer.byteLength(text.slice(0, end + 1)) };
}

const ended = (status: RunStatus) => status.state !== 'running';

export async function statusCommand(args: string[], io: StatusCommandIo = {}): Promise<number> {
  const out = io.out ?? ((line: string) => console.log(line));
  let json = args.includes('--json') || args.includes('--follow');
  const fail = (error: string): number => {
    if (json) out(JSON.stringify({ schemaVersion: 1, kind: 'kfb-status', exitCode: 2, error }));
    else console.error(`kfb status: ${error}`);
    return 2;
  };
  let values;
  let positionals: string[];
  try {
    ({ values, positionals } = parseArgs({
      args, strict: true, allowPositionals: true,
      options: {
        latest: { type: 'boolean' }, 'runs-root': { type: 'string' }, json: { type: 'boolean' }, follow: { type: 'boolean' },
        'stale-minutes': { type: 'string' }, 'interval-seconds': { type: 'string' }, help: { type: 'boolean', short: 'h' },
      },
    }));
  } catch (error) {
    return fail(`usage: ${(error as Error).message}`);
  }
  if (values.help) {
    out(STATUS_USAGE);
    return 0;
  }
  json = (values.json ?? false) || (values.follow ?? false);
  if (positionals.length > 1) return fail('usage: pass one run folder or workspace');
  if (positionals.length === 1 && values.latest) return fail('usage: pass a folder or --latest, not both');
  const staleMinutes = values['stale-minutes'] === undefined ? 5 : Number(values['stale-minutes']);
  const intervalSeconds = values['interval-seconds'] === undefined ? 2 : Number(values['interval-seconds']);
  if (!Number.isFinite(staleMinutes) || staleMinutes <= 0) return fail('usage: --stale-minutes must be a positive number');
  if (!Number.isFinite(intervalSeconds) || intervalSeconds <= 0) return fail('usage: --interval-seconds must be a positive number');

  let runDir: string;
  try {
    runDir = await resolveStatusTarget(positionals[0], values['runs-root']);
  } catch (error) {
    return fail((error as Error).message);
  }
  const options: StatusOptions = { staleSeconds: staleMinutes * 60, isAlive: io.isAlive };
  const summarise = () => summariseRun(runDir, { ...options, now: io.now?.() ?? new Date() });

  let status: RunStatus;
  try {
    status = summarise();
  } catch (error) {
    return fail((error as Error).message);
  }
  if (!values.follow) {
    out(json ? JSON.stringify(status, null, 2) : formatRunStatus(status));
    return 0;
  }

  // --follow: compact JSON lines, so a reader can split on newlines.
  out(JSON.stringify(status));
  const journal = getJournalPath(runDir);
  let offset = existsSync(journal) ? statSync(journal).size : 0;
  const sleep = io.sleep ?? ((ms: number) => delay(ms));
  while (!ended(status)) {
    await sleep(intervalSeconds * 1000);
    const next = readNewLines(journal, offset);
    offset = next.offset;
    for (const line of next.lines) out(line);
    try {
      status = summarise();
    } catch (error) {
      return fail((error as Error).message);
    }
  }
  // Lines written between the last poll and the end.
  for (const line of readNewLines(journal, offset).lines) out(line);
  out(JSON.stringify(status));
  return status.state === 'pass' ? 0 : 1;
}
