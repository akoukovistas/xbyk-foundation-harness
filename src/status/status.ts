// kfb status: what a run is doing or did, from the files it writes (run.json, run-journal.jsonl, heartbeat.jsonl,
// build-result.json, detached/*.json) - never from the orchestrator itself, so it works on a live run, a finished one,
// and one whose process died. Pure reads: kfb status never writes into a run folder.
//
// State (of the latest segment: a resume appends a new run-start to the same journal):
//   pass | fail | error  the segment has a run-end; its outcome
//   running              no run-end, and the heartbeat is fresh or the orchestrator's process is alive (a detached
//                        command that has not journaled yet counts while its process lives)
//   interrupted          no run-end, the heartbeat is stale (or missing) and no process of the run is alive: killed,
//                        crashed, or the machine restarted. kfb resume <workspace> continues it.
// A machine that sleeps stops the heartbeat and the process with it; on wake both carry on, so a stale heartbeat with
// a live process is reported as running with heartbeat.stale = true.
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs';
import path from 'node:path';

import { getJournalEvents, type JournalRecord } from '../core/journal.ts';
import { readDetachRecord, type DetachRecord } from '../cli/detach.ts';

export type RunState = 'running' | 'interrupted' | 'pass' | 'fail' | 'error';

export interface GateSummary {
  gate: string;
  passed: boolean;
  blockerCount: number;
  skipped: boolean;
}

export interface JudgeSummary {
  kind: string;
  attempt: number;
  verdict: string | null;
  blockerCount: number | null;
  /** True while the judge session has started and not ended. */
  running: boolean;
}

export interface WorkPackageSummary {
  id: string;
  /** The last wp-end outcome, or 'running' while a wp-start has no wp-end. */
  outcome: string;
  attempts: number;
  costUsd: number;
}

export interface StageSummary {
  stageId: string;
  /** green | failed | blocked | skipped from stage-end; running while started and not ended; null if never started. */
  outcome: string | null;
  fixAttempts: number;
  /** Gate results of the stage's first pass and of its latest pass (equal when it had one pass). */
  gates: { firstPass: GateSummary[]; lastPass: GateSummary[]; passes: number };
  judges: JudgeSummary[];
  workPackages: WorkPackageSummary[];
  costUsd: number;
}

export interface RateLimitWait {
  stageId: string;
  workPackageId: string;
  reason: string;
  at: string;
  backoffMinutes: number;
  /** at + backoffMinutes: when the retry starts. */
  resumesAt: string;
  /** Still waiting: no later wp-start for the package, and the run is running. */
  active: boolean;
}

/** What `kfb status --json` prints. schemaVersion changes only when a field changes meaning or goes away. */
export interface RunStatus {
  schemaVersion: 1;
  kind: 'kfb-status';
  runId: string;
  runDir: string;
  state: RunState;
  projectName: string | null;
  dryRun: boolean | null;
  workspacePath: string | null;
  createdAt: string | null;
  /** run-start events: 1 for a run never resumed. */
  segments: number;
  failureReason: string | null;
  current: { stageId: string | null; workPackageIds: string[]; activity: string | null };
  stages: StageSummary[];
  rateLimitWaits: RateLimitWait[];
  /** Sum of the journaled session costs (builders and judges): Claude Code's list-price estimate, not a bill. */
  spentUsdNotional: number;
  lastEvent: { at: string; event: string; stageId: string; workPackageId: string } | null;
  heartbeat: { lastAt: string | null; ageSeconds: number | null; stale: boolean };
  process: { pid: number | null; alive: boolean | null; source: 'journal' | 'detach-record' | null };
  detached: { logPath: string; recordPath: string; pid: number | null; exitCode: number | null; endedAt: string | null } | null;
  buildResult: string | null;
  report: string | null;
  exitCode: 0;
  error: null;
}

export interface StatusOptions {
  now?: Date;
  /** Heartbeat age after which it counts as stale; default 5 minutes (it beats every 30 s). */
  staleSeconds?: number;
  /** Process liveness; default process.kill(pid, 0). */
  isAlive?: (pid: number) => boolean;
}

export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: it exists but belongs to someone else.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

const str = (value: unknown): string => (value === null || value === undefined ? '' : String(value));
const num = (value: unknown): number => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};

/** Parses the .NET round-trip timestamps the journal writes (7 fractional digits) as well as plain ISO. */
export function parseTimestamp(value: unknown): number | null {
  if (typeof value !== 'string' || !value) return null;
  const ms = Date.parse(value.replace(/(\.\d{3})\d+/, '$1'));
  return Number.isFinite(ms) ? ms : null;
}

function lastHeartbeat(runDir: string): string | null {
  const file = path.join(runDir, 'heartbeat.jsonl');
  if (!existsSync(file)) return null;
  // Read only the tail: a long run's heartbeat file has thousands of lines.
  const size = statSync(file).size;
  const length = Math.min(size, 4096);
  const buffer = Buffer.alloc(length);
  const fd = openSync(file, 'r');
  try {
    readSync(fd, buffer, 0, length, size - length);
  } finally {
    closeSync(fd);
  }
  const lines = buffer.toString('utf8').split(/\r?\n/).filter((l) => l.trim());
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const at = (JSON.parse(lines[i]) as { at?: unknown }).at;
      if (typeof at === 'string') return at;
    } catch {
      // a partial first line of the tail
    }
  }
  return null;
}

/** The newest detached/<command>-<stamp>.json of the run, or null. */
export function latestDetachRecord(runDir: string): { record: DetachRecord; recordPath: string } | null {
  const dir = path.join(runDir, 'detached');
  let names: string[];
  try {
    names = readdirSync(dir).filter((n) => n.endsWith('.json') && !n.endsWith('.spec.json')).sort();
  } catch {
    return null;
  }
  for (let i = names.length - 1; i >= 0; i--) {
    const recordPath = path.join(dir, names[i]);
    const record = readDetachRecord(recordPath);
    if (record?.kind === 'kfb-detach-record') return { record, recordPath };
  }
  return null;
}

function readJson(file: string): Record<string, unknown> | null {
  try {
    return JSON.parse(readFileSync(file, 'utf8').replace(/^﻿/, '')) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function stageSummaries(records: readonly JournalRecord[]): StageSummary[] {
  const order: string[] = [];
  const stages = new Map<string, StageSummary & { passList: Map<string, GateSummary>[]; judgeMap: Map<string, JudgeSummary>; wpMap: Map<string, WorkPackageSummary>; fixesSinceStart: number }>();
  const get = (stageId: string) => {
    let stage = stages.get(stageId);
    if (!stage) {
      stage = {
        stageId, outcome: null, fixAttempts: 0, gates: { firstPass: [], lastPass: [], passes: 0 }, judges: [], workPackages: [], costUsd: 0,
        passList: [], judgeMap: new Map(), wpMap: new Map(), fixesSinceStart: 0,
      };
      stages.set(stageId, stage);
      order.push(stageId);
    }
    return stage;
  };
  const newPass = (stage: ReturnType<typeof get>) => {
    if (stage.passList.length === 0 || stage.passList.at(-1)!.size > 0) stage.passList.push(new Map());
  };

  for (const record of records) {
    const stageId = str(record.stageId);
    if (!stageId) continue;
    const workPackageId = str(record.workPackageId);
    switch (record.event) {
      case 'stage-start': {
        const stage = get(stageId);
        stage.outcome = 'running';
        stage.fixesSinceStart = 0;
        newPass(stage);
        break;
      }
      case 'stage-end': {
        const stage = get(stageId);
        stage.outcome = str(record.outcome) || 'unknown';
        stage.fixAttempts = record.fixAttempts !== undefined ? num(record.fixAttempts) : stage.fixesSinceStart;
        break;
      }
      case 'fix': {
        const stage = get(stageId);
        stage.fixesSinceStart++;
        if (stage.outcome === 'running') stage.fixAttempts = stage.fixesSinceStart;
        newPass(stage);
        break;
      }
      case 'gate': {
        const stage = get(stageId);
        if (stage.passList.length === 0) stage.passList.push(new Map());
        const gate = str(record.gate);
        stage.passList.at(-1)!.set(gate, { gate, passed: record.passed === true, blockerCount: num(record.blockerCount), skipped: record.skipped === true });
        break;
      }
      case 'judge': {
        const stage = get(stageId);
        const key = `${str(record.kind)}#${num(record.attempt)}`;
        if (record.phase === 'start') stage.judgeMap.set(key, { kind: str(record.kind), attempt: num(record.attempt), verdict: null, blockerCount: null, running: true });
        else {
          stage.judgeMap.set(key, { kind: str(record.kind), attempt: num(record.attempt), verdict: str(record.verdict) || null, blockerCount: num(record.blockerCount), running: false });
          stage.costUsd += num(record.costUsd);
        }
        break;
      }
      case 'wp-start': {
        if (!workPackageId) break;
        const stage = get(stageId);
        const wp = stage.wpMap.get(workPackageId) ?? { id: workPackageId, outcome: 'running', attempts: 0, costUsd: 0 };
        wp.outcome = 'running';
        wp.attempts++;
        stage.wpMap.set(workPackageId, wp);
        break;
      }
      case 'wp-end': {
        if (!workPackageId) break;
        const stage = get(stageId);
        const wp = stage.wpMap.get(workPackageId) ?? { id: workPackageId, outcome: '', attempts: 1, costUsd: 0 };
        wp.outcome = str(record.outcome) || 'unknown';
        wp.costUsd += num(record.costUsd);
        stage.costUsd += num(record.costUsd);
        stage.wpMap.set(workPackageId, wp);
        break;
      }
      default:
        break;
    }
  }

  const round = (n: number) => Math.round(n * 10000) / 10000;
  return order.map((id) => {
    const { passList, judgeMap, wpMap, fixesSinceStart: _f, ...stage } = stages.get(id)!;
    const passes = passList.filter((p) => p.size > 0).map((p) => [...p.values()]);
    return {
      ...stage,
      costUsd: round(stage.costUsd),
      gates: { firstPass: passes[0] ?? [], lastPass: passes.at(-1) ?? [], passes: passes.length },
      judges: [...judgeMap.values()],
      workPackages: [...wpMap.values()].map((wp) => ({ ...wp, costUsd: round(wp.costUsd) })),
    };
  });
}

/** Summarises a run folder. Throws when the folder is not a run (no run.json and no journal). */
export function summariseRun(runDir: string, options: StatusOptions = {}): RunStatus {
  const dir = path.resolve(runDir);
  const now = (options.now ?? new Date()).getTime();
  const staleSeconds = options.staleSeconds ?? 300;
  const isAlive = options.isAlive ?? processAlive;
  const runJson = readJson(path.join(dir, 'run.json'));
  const records = getJournalEvents(dir, { onUnparsable: () => {} });
  const detach = latestDetachRecord(dir);
  if (!runJson && records.length === 0 && !detach) throw new Error(`not a run folder (no run.json, run-journal.jsonl or detached record): ${dir}`);

  const lastStart = records.map((r) => r.event).lastIndexOf('run-start');
  const segment = lastStart >= 0 ? records.slice(lastStart) : records;
  const runEnd = [...segment].reverse().find((r) => r.event === 'run-end') ?? null;
  const lastEvent = records.at(-1) ?? null;

  const heartbeatAt = lastHeartbeat(dir);
  const heartbeatMs = parseTimestamp(heartbeatAt);
  const ageSeconds = heartbeatMs === null ? null : Math.max(0, Math.round((now - heartbeatMs) / 1000));
  const stale = ageSeconds === null || ageSeconds > staleSeconds;

  // The orchestrator's pid is on every journal line; a detached command that has not journaled yet has its record's
  // pid (the same process: the detached child is the orchestrator). Either one alive means the run is.
  const candidates: { pid: number; source: 'journal' | 'detach-record' }[] = [];
  if (lastEvent && num(lastEvent.processId) > 0) candidates.push({ pid: num(lastEvent.processId), source: 'journal' });
  if (detach?.record.pid && detach.record.exitCode === null && !candidates.some((c) => c.pid === detach.record.pid)) {
    candidates.push({ pid: detach.record.pid, source: 'detach-record' });
  }
  const live = candidates.find((c) => isAlive(c.pid));
  const chosen = live ?? candidates[0] ?? null;
  const pid = chosen?.pid ?? null;
  const source = chosen?.source ?? null;
  const alive = chosen ? Boolean(live) : null;

  let state: RunState;
  if (runEnd) {
    const outcome = str(runEnd.outcome);
    state = outcome === 'pass' ? 'pass' : outcome === 'fail' ? 'fail' : 'error';
  } else if (detach?.record.exitCode !== null && detach?.record.exitCode !== undefined && (parseTimestamp(detach.record.startedAt) ?? 0) >= (parseTimestamp(lastEvent?.at) ?? 0) && segment.length === 0) {
    // The detached command ended before it journaled anything: refused or failed preflight. Its log says why.
    state = detach.record.exitCode === 0 ? 'pass' : 'error';
  } else if (!stale || alive === true) {
    state = 'running';
  } else {
    state = 'interrupted';
  }

  const buildResultPath = path.join(dir, 'build-result.json');
  const buildResult = runEnd && existsSync(buildResultPath) ? readJson(buildResultPath) : null;
  const checkpoint01 = records.find((r) => r.event === 'checkpoint' && r.stageId === '01-foundation' && r.workspacePath);
  const workspacePath = str(buildResult?.workspacePath) || str(checkpoint01?.workspacePath) || null;

  let failureReason: string | null = null;
  if (state === 'fail' || state === 'error') {
    failureReason = str(buildResult?.failureReason) || str([...segment].reverse().find((r) => r.event === 'interrupted')?.reason) || null;
    if (!failureReason && segment.length === 0 && detach) failureReason = `the detached command exited ${detach.record.exitCode} before the run started; see ${detach.record.logPath}`;
  } else if (state === 'interrupted') {
    failureReason = `no heartbeat for ${ageSeconds === null ? 'the whole run' : `${ageSeconds} s`} and no live process: the run was stopped; continue it with kfb resume <workspace>`;
  }

  const stages = stageSummaries(records);
  const running = state === 'running';
  const inFlight = new Map<string, string>();
  for (const r of segment) {
    const key = `${str(r.stageId)}/${str(r.workPackageId)}`;
    if (r.event === 'wp-start' && r.workPackageId) inFlight.set(key, str(r.workPackageId));
    if (r.event === 'wp-end') inFlight.delete(key);
  }
  const rateLimitWaits: RateLimitWait[] = [];
  records.forEach((r, index) => {
    if (r.event !== 'wp-retry') return;
    const atMs = parseTimestamp(r.at) ?? 0;
    const backoffMinutes = num(r.backoffMinutes);
    const workPackageId = str(r.workPackageId);
    // Over once the package started again, or the segment it waited in ended (a later run-start or run-end).
    const over = records.slice(index + 1).some((later) => later.event === 'run-start' || later.event === 'run-end'
      || (later.event === 'wp-start' && str(later.stageId) === str(r.stageId) && str(later.workPackageId) === workPackageId));
    rateLimitWaits.push({
      stageId: str(r.stageId), workPackageId, reason: str(r.reason), at: str(r.at), backoffMinutes,
      resumesAt: new Date(atMs + backoffMinutes * 60_000).toISOString(),
      active: running && !over,
    });
  });

  const currentStage = running ? (stages.filter((s) => s.outcome === 'running').at(-1)?.stageId ?? null) : null;
  let activity: string | null = null;
  if (running) {
    const segmentLast = segment.at(-1);
    if (rateLimitWaits.some((w) => w.active)) activity = 'waiting-rate-limit';
    else if (!segmentLast) activity = 'starting';
    else if (segmentLast.event === 'judge' && segmentLast.phase === 'start') activity = 'judging';
    else if (inFlight.size > 0) activity = 'building';
    else if (segmentLast.event === 'gate') activity = 'gates';
    else if (segmentLast.event === 'fix') activity = 'fixing';
    else if (segmentLast.event === 'run-start') activity = 'provisioning';
    else activity = segmentLast.event;
  }

  const spent = records.reduce((sum, r) => sum + ((r.event === 'wp-end' || (r.event === 'judge' && r.phase === 'end')) ? num(r.costUsd) : 0), 0);
  const reportPath = path.join(dir, 'BUILD-REPORT.md');
  return {
    schemaVersion: 1,
    kind: 'kfb-status',
    runId: path.basename(dir),
    runDir: dir,
    state,
    projectName: str(runJson?.projectName) || null,
    dryRun: typeof runJson?.dryRun === 'boolean' ? runJson.dryRun : null,
    workspacePath,
    createdAt: str(runJson?.createdAt) || null,
    segments: Math.max(records.filter((r) => r.event === 'run-start').length, runJson ? 1 : 0),
    failureReason,
    current: { stageId: currentStage, workPackageIds: running ? [...inFlight.values()] : [], activity },
    stages,
    rateLimitWaits,
    spentUsdNotional: Math.round(spent * 10000) / 10000,
    lastEvent: lastEvent ? { at: str(lastEvent.at), event: str(lastEvent.event), stageId: str(lastEvent.stageId), workPackageId: str(lastEvent.workPackageId) } : null,
    heartbeat: { lastAt: heartbeatAt, ageSeconds, stale },
    process: { pid, alive, source },
    detached: detach ? { logPath: detach.record.logPath, recordPath: detach.recordPath, pid: detach.record.pid, exitCode: detach.record.exitCode, endedAt: detach.record.endedAt } : null,
    buildResult: runEnd && existsSync(buildResultPath) ? buildResultPath : null,
    report: runEnd && existsSync(reportPath) ? reportPath : null,
    exitCode: 0,
    error: null,
  };
}

/** One screen of text for a person. */
export function formatRunStatus(status: RunStatus): string {
  const lines = [`Run ${status.runId}: ${status.state.toUpperCase()}${status.projectName ? ` (${status.projectName}${status.dryRun ? ', dry run' : ''})` : ''}`];
  lines.push(`  folder    ${status.runDir}`);
  if (status.workspacePath) lines.push(`  workspace ${status.workspacePath}`);
  if (status.current.stageId || status.current.activity) {
    lines.push(`  now       ${status.current.stageId ?? '-'} ${status.current.activity ?? ''}${status.current.workPackageIds.length ? ` (${status.current.workPackageIds.join(', ')})` : ''}`);
  }
  for (const wait of status.rateLimitWaits.filter((w) => w.active)) lines.push(`  waiting   ${wait.stageId}/${wait.workPackageId} ${wait.reason}, retry at ${wait.resumesAt}`);
  for (const stage of status.stages) {
    const failedGates = stage.gates.lastPass.filter((g) => !g.passed).map((g) => `${g.gate}${g.skipped ? ' (skipped)' : ` (${g.blockerCount})`}`);
    const judge = stage.judges.filter((j) => !j.running).at(-1);
    lines.push(`  ${stage.stageId.padEnd(24)} ${String(stage.outcome ?? '-').padEnd(8)} fixes ${stage.fixAttempts}, gate passes ${stage.gates.passes}${failedGates.length ? `, failing ${failedGates.join(', ')}` : ''}${judge ? `, judge ${judge.kind} ${judge.verdict}` : ''}, ${stage.costUsd.toFixed(2)} USD`);
  }
  lines.push(`  spent     ${status.spentUsdNotional.toFixed(2)} USD (list-price estimate)`);
  lines.push(`  last      ${status.lastEvent ? `${status.lastEvent.event} at ${status.lastEvent.at}` : 'no journal yet'}; heartbeat ${status.heartbeat.ageSeconds === null ? 'none' : `${status.heartbeat.ageSeconds} s ago${status.heartbeat.stale ? ' (stale)' : ''}`}; pid ${status.process.pid ?? '-'} ${status.process.alive === null ? '' : status.process.alive ? 'alive' : 'gone'}`);
  if (status.failureReason) lines.push(`  reason    ${status.failureReason}`);
  if (status.detached?.logPath) lines.push(`  log       ${status.detached.logPath}`);
  if (status.report) lines.push(`  report    ${status.report}`);
  return lines.join('\n');
}
