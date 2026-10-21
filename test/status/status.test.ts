// kfb status: the summary of synthetic run folders in every state, and the command's targets, --json and --follow.
import assert from 'node:assert/strict';
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { statusCommand } from '../../src/cli/commands/status.ts';
import { formatRunStatus, parseTimestamp, summariseRun } from '../../src/status/status.ts';

const T0 = Date.UTC(2026, 9, 22, 8, 0, 0);
const at = (minutes: number) => new Date(T0 + minutes * 60_000).toISOString().replace('Z', '0000+00:00');
const NOW = new Date(T0 + 60 * 60_000);
const ORCHESTRATOR = 4242;

type Line = Record<string, unknown>;
const ev = (minutes: number, event: string, stageId = '', workPackageId = '', data: Record<string, unknown> = {}): Line =>
  ({ at: at(minutes), event, stageId, workPackageId, processId: ORCHESTRATOR, ...data });

async function temp(t: { after: (fn: () => Promise<void>) => void }): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'kfb-status-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function makeRun(root: string, name: string, lines: Line[], options: { heartbeatAt?: number; runJson?: object } = {}): Promise<string> {
  const dir = path.join(root, name);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'run.json'), JSON.stringify(options.runJson ?? { runId: name, projectName: 'Acme', dryRun: true, createdAt: at(0) }));
  await writeFile(path.join(dir, 'run-journal.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + (lines.length ? '\n' : ''));
  if (options.heartbeatAt !== undefined) {
    const beats = [0, options.heartbeatAt].map((m) => JSON.stringify({ at: at(m), label: name, workingSetMb: 80 })).join('\n');
    await writeFile(path.join(dir, 'heartbeat.jsonl'), `${beats}\n`);
  }
  return dir;
}

/** A stage that failed its first gate pass, was fixed once, and went green on the second pass with a judge. */
const STAGE_02: Line[] = [
  ev(0, 'run-start', '', '', { runId: 'r', projectName: 'Acme', dryRun: true, parameterSet: 'FromBuildResources' }),
  ev(5, 'checkpoint', '01-foundation', '', { outcome: 'green', workspacePath: 'C:\\xbyk-builds\\acme-1', tag: 'stage-01-green' }),
  ev(6, 'stage-start', '02-brochure_site'),
  ev(6, 'wp-start', '02-brochure_site', '02.1', { attempt: 1, sessionId: 's1' }),
  ev(10, 'wp-end', '02-brochure_site', '02.1', { attempt: 1, outcome: 'completed', costUsd: 1.5 }),
  ev(10, 'gate', '02-brochure_site', '', { gate: 'build', passed: true, blockerCount: 0 }),
  ev(11, 'gate', '02-brochure_site', '', { gate: 'design', passed: false, blockerCount: 3 }),
  ev(11, 'gate', '02-brochure_site', '', { gate: 'e2e', passed: false, blockerCount: 0, skipped: true, skippedBecause: ['design'] }),
  ev(12, 'fix', '02-brochure_site', '', { attempt: 1, blockerCount: 3 }),
  ev(12, 'wp-start', '02-brochure_site', 'fix-1', { attempt: 1 }),
  ev(15, 'wp-end', '02-brochure_site', 'fix-1', { attempt: 1, outcome: 'completed', costUsd: 0.5 }),
  ev(16, 'gate', '02-brochure_site', '', { gate: 'build', passed: true, blockerCount: 0 }),
  ev(16, 'gate', '02-brochure_site', '', { gate: 'design', passed: true, blockerCount: 0 }),
  ev(16, 'gate', '02-brochure_site', '', { gate: 'e2e', passed: true, blockerCount: 0 }),
  ev(17, 'judge', '02-brochure_site', '', { kind: 'design', attempt: 1, phase: 'start' }),
  ev(18, 'judge', '02-brochure_site', '', { kind: 'design', attempt: 1, phase: 'end', verdict: 'pass', blockerCount: 0, costUsd: 0.25 }),
  ev(19, 'stage-end', '02-brochure_site', '', { outcome: 'green', fixAttempts: 1, costUsd: 2.25 }),
];

test('a finished run: per-stage outcome, gate first and last pass, fixes, judges, spend, workspace', async (t) => {
  const root = await temp(t);
  const dir = await makeRun(root, 'r-pass', [...STAGE_02, ev(20, 'run-end', '', '', { outcome: 'pass', spentUsd: 2.25 })], { heartbeatAt: 20 });
  const status = summariseRun(dir, { now: NOW, isAlive: () => false });
  assert.equal(status.schemaVersion, 1);
  assert.equal(status.kind, 'kfb-status');
  assert.equal(status.state, 'pass');
  assert.equal(status.workspacePath, 'C:\\xbyk-builds\\acme-1');
  assert.equal(status.projectName, 'Acme');
  assert.equal(status.spentUsdNotional, 2.25);
  assert.equal(status.failureReason, null);
  assert.deepEqual(status.current, { stageId: null, workPackageIds: [], activity: null });
  const stage = status.stages.find((s) => s.stageId === '02-brochure_site')!;
  assert.equal(stage.outcome, 'green');
  assert.equal(stage.fixAttempts, 1);
  assert.equal(stage.gates.passes, 2);
  assert.deepEqual(stage.gates.firstPass.map((g) => [g.gate, g.passed, g.blockerCount, g.skipped]), [['build', true, 0, false], ['design', false, 3, false], ['e2e', false, 0, true]]);
  assert.ok(stage.gates.lastPass.every((g) => g.passed));
  assert.deepEqual(stage.judges, [{ kind: 'design', attempt: 1, verdict: 'pass', blockerCount: 0, running: false }]);
  assert.deepEqual(stage.workPackages.map((w) => [w.id, w.outcome, w.attempts]), [['02.1', 'completed', 1], ['fix-1', 'completed', 1]]);
  assert.match(formatRunStatus(status), /Run r-pass: PASS[\s\S]*02-brochure_site\s+green\s+fixes 1, gate passes 2, judge design pass/);
});

test('fail and error come from run-end; error carries the interrupted reason', async (t) => {
  const root = await temp(t);
  const failed = await makeRun(root, 'r-fail', [...STAGE_02.slice(0, 8), ev(20, 'stage-end', '02-brochure_site', '', { outcome: 'failed', fixAttempts: 2 }), ev(21, 'run-end', '', '', { outcome: 'fail' })]);
  assert.equal(summariseRun(failed, { now: NOW }).state, 'fail');
  const errored = await makeRun(root, 'r-error', [STAGE_02[0], ev(1, 'interrupted', '', '', { reason: 'Preflight blocked: no licence' }), ev(1, 'run-end', '', '', { outcome: 'error' })]);
  const status = summariseRun(errored, { now: NOW });
  assert.equal(status.state, 'error');
  assert.equal(status.failureReason, 'Preflight blocked: no licence');
});

test('running: a fresh heartbeat; current stage, work packages in flight and activity', async (t) => {
  const root = await temp(t);
  const dir = await makeRun(root, 'r-running', STAGE_02.slice(0, 4), { heartbeatAt: 59 });
  const status = summariseRun(dir, { now: NOW, isAlive: () => false });
  assert.equal(status.state, 'running');
  assert.deepEqual(status.current, { stageId: '02-brochure_site', workPackageIds: ['02.1'], activity: 'building' });
  assert.equal(status.heartbeat.stale, false);
  assert.equal(status.heartbeat.ageSeconds, 60);
  assert.equal(status.stages.find((s) => s.stageId === '02-brochure_site')!.outcome, 'running');
});

test('interrupted: no run-end, a stale heartbeat and a dead process; a live process keeps it running (a sleeping machine)', async (t) => {
  const root = await temp(t);
  const dir = await makeRun(root, 'r-dead', STAGE_02.slice(0, 4), { heartbeatAt: 30 });
  const dead = summariseRun(dir, { now: NOW, isAlive: () => false });
  assert.equal(dead.state, 'interrupted');
  assert.deepEqual(dead.process, { pid: ORCHESTRATOR, alive: false, source: 'journal' });
  assert.match(dead.failureReason!, /no heartbeat for 1800 s and no live process[\s\S]*kfb resume/);
  const asleep = summariseRun(dir, { now: NOW, isAlive: (pid) => pid === ORCHESTRATOR });
  assert.equal(asleep.state, 'running');
  assert.equal(asleep.heartbeat.stale, true);
  // --stale-minutes widens the window.
  assert.equal(summariseRun(dir, { now: NOW, isAlive: () => false, staleSeconds: 3600 }).state, 'running');
});

test('a rate-limit wait: when it resumes, active until the package starts again', async (t) => {
  const root = await temp(t);
  const waiting = [
    ...STAGE_02.slice(0, 4),
    ev(9, 'wp-end', '02-brochure_site', '02.1', { attempt: 1, outcome: 'rate-limit', costUsd: 2 }),
    ev(9, 'wp-retry', '02-brochure_site', '02.1', { workPackageId: '02.1', attempt: 2, reason: 'rate-limit', backoffMinutes: 225, resumeSessionId: 's1' }),
  ];
  const dir = await makeRun(root, 'r-wait', waiting, { heartbeatAt: 59 });
  const status = summariseRun(dir, { now: NOW });
  assert.deepEqual(status.rateLimitWaits, [{
    stageId: '02-brochure_site', workPackageId: '02.1', reason: 'rate-limit', at: at(9), backoffMinutes: 225,
    resumesAt: new Date(T0 + (9 + 225) * 60_000).toISOString(), active: true,
  }]);
  assert.equal(status.current.activity, 'waiting-rate-limit');
  assert.match(formatRunStatus(status), /waiting\s+02-brochure_site\/02\.1 rate-limit, retry at 2026-10-22T11:54:00.000Z/);
  await appendFile(path.join(dir, 'run-journal.jsonl'), `${JSON.stringify(ev(58, 'wp-start', '02-brochure_site', '02.1', { attempt: 2 }))}\n`);
  const resumed = summariseRun(dir, { now: NOW });
  assert.equal(resumed.rateLimitWaits[0].active, false);
  assert.deepEqual(resumed.current.workPackageIds, ['02.1']);
  assert.equal(resumed.stages[0].workPackages[0].attempts, 2);
});

test('a resumed run: the latest segment decides the state; spend sums every segment', async (t) => {
  const root = await temp(t);
  const lines = [
    ...STAGE_02.slice(0, 5), ev(11, 'interrupted', '', '', { reason: 'killed' }), ev(11, 'run-end', '', '', { outcome: 'error' }),
    ev(30, 'run-start', '', '', { parameterSet: 'Resume' }), ev(31, 'stage-start', '02-brochure_site', '', { resume: true }),
    ev(31, 'wp-start', '02-brochure_site', '02.2'), ev(40, 'wp-end', '02-brochure_site', '02.2', { outcome: 'completed', costUsd: 1 }),
  ];
  const dir = await makeRun(root, 'r-resumed', lines, { heartbeatAt: 59 });
  const status = summariseRun(dir, { now: NOW });
  assert.equal(status.state, 'running');
  assert.equal(status.segments, 2);
  assert.equal(status.spentUsdNotional, 2.5);
  assert.equal(status.failureReason, null);
});

test('parseTimestamp reads the journal\'s 7-digit round-trip format', () => {
  assert.equal(parseTimestamp('2026-10-21T22:32:30.8490000+00:00'), Date.UTC(2026, 9, 21, 22, 32, 30, 849));
  assert.equal(parseTimestamp('nope'), null);
});

test('kfb status: a run folder, a workspace, --latest under --runs-root; --json; errors are exit 2', async (t) => {
  const root = await temp(t);
  const runs = path.join(root, 'runs');
  const old = await makeRun(runs, '20261022-070000-acme', [...STAGE_02, ev(20, 'run-end', '', '', { outcome: 'pass' })]);
  const workspace = path.join(root, 'ws');
  await mkdir(workspace);
  await writeFile(path.join(workspace, 'workspace-info.json'), JSON.stringify({ projectName: 'Acme', runPath: old }));
  const out: string[] = [];
  const io = { out: (line: string) => out.push(line), now: () => NOW, isAlive: () => false };

  assert.equal(await statusCommand([old, '--json'], io), 0);
  assert.equal(JSON.parse(out.pop()!).state, 'pass');
  assert.equal(await statusCommand([workspace, '--json'], io), 0);
  assert.equal(JSON.parse(out.pop()!).runDir, old);
  // The newest by activity, not by name.
  await new Promise((resolve) => setTimeout(resolve, 20));
  await makeRun(runs, '20261021-000000-older-name', STAGE_02.slice(0, 3));
  assert.equal(await statusCommand(['--latest', '--runs-root', runs, '--json'], io), 0);
  assert.equal(JSON.parse(out.pop()!).runId, '20261021-000000-older-name');
  assert.equal(await statusCommand(['--runs-root', runs], io), 0);
  assert.match(out.pop()!, /^Run 20261021-000000-older-name: INTERRUPTED/);

  assert.equal(await statusCommand([path.join(root, 'missing'), '--json'], io), 2);
  assert.deepEqual(JSON.parse(out.pop()!), { schemaVersion: 1, kind: 'kfb-status', exitCode: 2, error: `no such folder: ${path.join(root, 'missing')}` });
  assert.equal(await statusCommand(['--latest', '--runs-root', path.join(root, 'empty'), '--json'], io), 2);
  assert.match(JSON.parse(out.pop()!).error, /no run under/);
  assert.equal(await statusCommand([old, '--latest', '--json'], io), 2);
  assert.equal(await statusCommand(['--bogus', '--json'], io), 2);
});

test('kfb status --follow: a status line, the journal events as written, a final status; exit by outcome', async (t) => {
  const root = await temp(t);
  const dir = await makeRun(root, 'r-follow', STAGE_02.slice(0, 4), { heartbeatAt: 59 });
  const journal = path.join(dir, 'run-journal.jsonl');
  const appended = [ev(59, 'wp-end', '02-brochure_site', '02.1', { outcome: 'completed', costUsd: 1 }), ev(59, 'stage-end', '02-brochure_site', '', { outcome: 'green' }), ev(59, 'run-end', '', '', { outcome: 'pass' })];
  let polls = 0;
  const out: string[] = [];
  const code = await statusCommand([dir, '--follow', '--interval-seconds', '1'], {
    out: (line) => out.push(line),
    now: () => NOW,
    isAlive: () => false,
    sleep: async () => {
      // The run writes one event per poll.
      if (polls < appended.length) await appendFile(journal, `${JSON.stringify(appended[polls])}\n`);
      polls++;
    },
  });
  assert.equal(code, 0);
  const parsed = out.map((line) => JSON.parse(line));
  assert.equal(parsed[0].kind, 'kfb-status');
  assert.equal(parsed[0].state, 'running');
  assert.deepEqual(parsed.slice(1, -1).map((p) => p.event), ['wp-end', 'stage-end', 'run-end']);
  assert.equal(parsed.at(-1).kind, 'kfb-status');
  assert.equal(parsed.at(-1).state, 'pass');

  // A run that dies while followed ends the stream with interrupted, exit 1.
  const dying = await makeRun(root, 'r-dying', STAGE_02.slice(0, 4), { heartbeatAt: 59 });
  const lines: string[] = [];
  let clock = NOW.getTime();
  const dyingCode = await statusCommand([dying, '--follow'], { out: (l) => lines.push(l), now: () => new Date(clock), isAlive: () => false, sleep: async () => { clock += 10 * 60_000; } });
  assert.equal(dyingCode, 1);
  assert.equal(JSON.parse(lines.at(-1)!).state, 'interrupted');
});

test('a detached command before its first journal line: running while its process lives, error with the log if it exited', async (t) => {
  const root = await temp(t);
  const dir = path.join(root, 'r-detached');
  await mkdir(path.join(dir, 'detached'), { recursive: true });
  const record = {
    schemaVersion: 1, kind: 'kfb-detach-record', launcher: 'spawn', taskName: null, argv: ['build'], logPath: path.join(dir, 'detached', 'build-x.log'),
    launcherPid: 10, pid: 11, startedAt: new Date(T0).toISOString(), endedAt: null, exitCode: null, error: null,
  };
  await writeFile(path.join(dir, 'detached', 'build-x.json'), JSON.stringify(record));
  await writeFile(path.join(dir, 'detached', 'build-x.spec.json'), JSON.stringify({ schemaVersion: 1 }));
  const starting = summariseRun(dir, { now: NOW, isAlive: (pid) => pid === 11 });
  assert.equal(starting.state, 'running');
  assert.equal(starting.current.activity, 'starting');
  assert.deepEqual(starting.process, { pid: 11, alive: true, source: 'detach-record' });
  assert.equal(starting.detached!.logPath, record.logPath);

  await writeFile(path.join(dir, 'detached', 'build-x.json'), JSON.stringify({ ...record, exitCode: 2, endedAt: new Date(T0 + 1000).toISOString() }));
  const refused = summariseRun(dir, { now: NOW, isAlive: () => false });
  assert.equal(refused.state, 'error');
  assert.match(refused.failureReason!, /exited 2 before the run started; see .*build-x\.log/);
  assert.throws(() => summariseRun(path.join(root, 'empty-dir-that-is-not-a-run')), /not a run folder/);
});
