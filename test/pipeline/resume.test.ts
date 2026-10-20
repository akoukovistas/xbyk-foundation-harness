// kfb resume: a run continued in its workspace keeps what the earlier run finished, continues what it left
// unfinished, skips a green stage and revises one on request. The POC has no golden for these; the expectations are
// the rules of its Invoke-StagePipeline.ps1 work-package loop.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { after, describe, it } from 'node:test';

import { getJournalEvents, writeJournalEvent, type JournalRecord } from '../../src/core/journal.ts';
import { readJsonFile } from '../../src/core/json.ts';
import { loadScenarios, runScenario, type Scenario, type ScenarioRun } from './parity-harness.ts';

const scenarios = await loadScenarios();
const scenario = (id: string): Scenario => scenarios.find((s) => s.id === id)!;
const STAGE = '02-brochure_site';

/** The journal events the latest run (from its run-start) wrote. */
function lastRunEvents(runDir: string): JournalRecord[] {
  const events = getJournalEvents(runDir);
  let start = 0;
  events.forEach((e, index) => {
    if (e.event === 'run-start') start = index;
  });
  return events.slice(start);
}

const runs: ScenarioRun[] = [];
after(async () => {
  for (const run of runs) await run.cleanup();
});

// The runs happen one after the other before any test is declared: each steers the stub through the process
// environment, so two must never overlap.
const errorRun = await runScenario(scenario('error'));
runs.push(errorRun);
const errorSession = getJournalEvents(errorRun.runDir, { event: 'wp-start' }).find((e) => e.workPackageId === '02.1')!.sessionId as string;
// A crash under 02.2: started, never ended.
writeJournalEvent(errorRun.runDir, 'wp-start', { stageId: STAGE, workPackageId: '02.2', data: { attempt: 1, sessionId: 'interrupted-session-02-2' } });
const errorResumed = await errorRun.resume();

const blockedRun = await runScenario(scenario('blocking'), { maxFixAttempts: 0 });
runs.push(blockedRun);
const blockedSessions = new Map(getJournalEvents(blockedRun.runDir, { event: 'wp-end' }).map((e) => [e.workPackageId, e.sessionId]));
const blockedResumed = await blockedRun.resume({ stages: ['02'], maxFixAttempts: 0 });

const greenRun = await runScenario(scenario('success'));
runs.push(greenRun);
const greenResumed = await greenRun.resume();
const greenEvents = lastRunEvents(greenResumed.runDir);
const brief = path.join(path.dirname(greenRun.runDir), 'brief.md');
await writeFile(brief, 'Make the home hero heading say "Ride further".\n', 'utf8');
const revised = await greenRun.resume({ stages: ['02'], reviseBriefPath: brief });

describe('resume after every session ended in an API error', () => {
  const first = errorRun;
  const firstSession = errorSession;
  const resumed = errorResumed;
  const events = lastRunEvents(resumed.runDir);

  it('reuses the run folder and journals the Resume parameter set', () => {
    assert.equal(resumed.runDir, first.runDir);
    assert.equal(events[0].parameterSet, 'Resume');
  });

  it('re-enters the failed stage as a resume', () => {
    const start = events.find((e) => e.event === 'stage-start')!;
    assert.equal(start.resume, true);
  });

  it('continues the API-error session with the next attempt and a continuation prompt', async () => {
    const start = events.find((e) => e.event === 'wp-start' && e.workPackageId === '02.1')!;
    assert.equal(start.attempt, 5);
    assert.equal(start.sessionId, firstSession);
    const prompt = await readFile(path.join(resumed.runDir, 'evidence', STAGE, 'prompt-02.1-retry5.md'), 'utf8');
    assert.match(prompt, /^Your previous session on this work package was interrupted by an API rate limit or error\./);
    assert.match(prompt, /\nThe original brief follows\.\n\n# Northwind Bikes/);
  });

  it('continues a session the harness died under in its own session, saying the machine stopped', async () => {
    const start = events.find((e) => e.event === 'wp-start' && e.workPackageId === '02.2')!;
    assert.equal(start.attempt, 2);
    assert.equal(start.sessionId, 'interrupted-session-02-2');
    const prompt = await readFile(path.join(resumed.runDir, 'evidence', STAGE, 'prompt-02.2-retry2.md'), 'utf8');
    assert.match(prompt, /^Your previous session on this work package was cut off when the build machine stopped/);
  });

  it('starts the packages the earlier run never reached fresh, and goes green', () => {
    const fresh = events.filter((e) => e.event === 'wp-start' && e.workPackageId !== '02.1' && e.workPackageId !== '02.2');
    assert.deepEqual(fresh.map((e) => `${e.workPackageId}#${e.attempt}`).sort(), ['02.3#1', '02.4-1#1', '02.4-2#1', '02.4-3#1', '02.5#1']);
    assert.equal(resumed.exitCode, 0);
    assert.deepEqual(events.at(-1)?.outcome, 'pass');
  });
});

describe('resume of a stage whose packages all completed', () => {
  const first = blockedRun;
  const sessions = blockedSessions;
  const resumed = blockedResumed;
  const events = lastRunEvents(resumed.runDir);

  it('runs no package again: re-running a completed session would create its content twice', () => {
    assert.equal(first.exitCode, 1);
    assert.equal(events.filter((e) => e.event === 'wp-start').length, 0);
  });

  it('keeps the earlier records in the stage result', async () => {
    const result = (await readJsonFile(path.join(resumed.runDir, 'build-result.json'))) as { stages: { workPackages: { id: string; sessionId: string }[]; resultText: string }[] };
    const packages = result.stages[0].workPackages;
    assert.deepEqual(packages.map((p) => p.id), ['02.1', '02.2', '02.3', '02.4-1', '02.4-2', '02.4-3', '02.5']);
    for (const p of packages) assert.equal(p.sessionId, sessions.get(p.id));
    assert.match(result.stages[0].resultText, /^\[02\.1\] Completed in an earlier run of this workspace/);
  });

  it('still runs the gates, which still block', () => {
    assert.deepEqual(events.filter((e) => e.event === 'gate').map((e) => `${e.gate}:${e.passed}`), ['mcp:true', 'static:false']);
    assert.equal(resumed.exitCode, 1);
  });
});

describe('resume of a green run', () => {
  const first = greenRun;
  const resumed = greenResumed;
  const events = greenEvents;

  it('skips the stage the journal recorded green and passes', () => {
    assert.equal(first.exitCode, 0);
    assert.deepEqual(events.map((e) => e.event), ['run-start', 'run-end']);
    assert.equal(resumed.exitCode, 0);
  });

  it('revises a green stage on the owner brief: one builder pass, then gates, judge and a new checkpoint', async () => {
    const revision = lastRunEvents(revised.runDir);
    const names = revision.map((e) => (e.event === 'wp-start' || e.event === 'wp-end' ? `${e.event}:${e.workPackageId}` : e.event === 'gate' ? `gate:${e.gate}` : e.event));
    assert.deepEqual(names.slice(0, 7), ['run-start', 'stage-start', 'gate:mcp', 'revise', 'wp-start:revise', 'wp-end:revise', 'gate:static']);
    assert.ok(names.includes('judge'));
    assert.deepEqual(names.slice(-3), ['checkpoint', 'stage-end', 'run-end']);
    const written = await readFile(path.join(revised.runDir, 'evidence', STAGE, 'REVISION-BRIEF.md'), 'utf8');
    assert.match(written, /^Revision of stage 02-brochure_site\./);
    assert.match(written, /## The owner's brief\n\nMake the home hero heading say "Ride further"\.\r?\n$/);
    assert.equal(revised.exitCode, 0);
  });
});
