// kfb resume: a run continued in its workspace keeps what the earlier run finished, continues what it left
// unfinished, skips a green stage and revises one on request. The POC has no golden for these; the expectations are
// the rules of its Invoke-StagePipeline.ps1 work-package loop.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { after, describe, it } from 'node:test';

import { getJournalEvents, writeJournalEvent, type JournalRecord } from '../../src/core/journal.ts';
import { readJsonFile } from '../../src/core/json.ts';
import { parseBuildArguments } from '../../src/cli/commands/build.ts';
import { resolveRunScope, type RunRecord } from '../../src/pipeline/run.ts';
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

// D-15: a --stage 02 build with one fix attempt, resumed twice: without options, then overriding the fix attempts.
const scopedRun = await runScenario(scenario('blocking'));
runs.push(scopedRun);
const scopedRecords = [await readJsonFile(path.join(scopedRun.runDir, 'run.json')) as RunRecord];
const scopedResumed = await scopedRun.resume({ maxRunBudgetUsd: undefined });
scopedRecords.push(await readJsonFile(path.join(scopedRun.runDir, 'run.json')) as RunRecord);
const scopedResumedEvents = lastRunEvents(scopedResumed.runDir);
const scopedResult = await readJsonFile(path.join(scopedResumed.runDir, 'build-result.json')) as { stages: { id: string }[]; budget: { capUsd: number } };
await scopedRun.resume({ maxFixAttempts: 0 });
scopedRecords.push(await readJsonFile(path.join(scopedRun.runDir, 'run.json')) as RunRecord);

const greenRun = await runScenario(scenario('success'));
runs.push(greenRun);
const greenResumed = await greenRun.resume();
const greenEvents = lastRunEvents(greenResumed.runDir);
// Read now: the revision below rewrites both.
const greenResumedResult = await readJsonFile(path.join(greenResumed.runDir, 'build-result.json')) as { stages: Record<string, unknown>[]; budget: { spentUsd: number } };
const greenResumedReport = await readFile(path.join(greenResumed.runDir, 'BUILD-REPORT.md'), 'utf8');
const greenFirstSpent = getJournalEvents(greenRun.runDir).filter((e) => e.event === 'wp-end' || e.event === 'judge').reduce((sum, e) => sum + (Number(e.costUsd) || 0), 0);
const brief = path.join(path.dirname(greenRun.runDir), 'brief.md');
// A revise-routes block on a resume without --inputs (POC #9 item 7: the POC read it only when inputs came along).
const reviseRoutes = [{ channel: 'NorthwindWeb', routeKey: 'offers', path: '/offers', title: 'Offers', archetype: 'landing', pageType: 'Demo.LandingPage', template: 'Demo.Landing' }];
await writeFile(brief, `Make the home hero heading say "Ride further".\n\n\`\`\`json revise-routes\n${JSON.stringify(reviseRoutes)}\n\`\`\`\n`, 'utf8');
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
    // D-14: the gates after the blocking static gate still run (the fakes pass them).
    assert.deepEqual(events.filter((e) => e.event === 'gate').map((e) => `${e.gate}:${e.passed}`),
      ['mcp:true', 'static:false', 'build:true', 'codegen:true', 'unit:true', 'e2e-lint:true', 'ci-store:true', 'ci-xml:true', 'boot:true', 'smoke:true']);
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

  it('still reports the stage an earlier invocation took green, and what the whole run spent', () => {
    const stage = greenResumedResult.stages.find((s) => s.id === STAGE)!;
    assert.equal(stage.outcome, 'green');
    assert.equal(stage.earlier, true);
    assert.ok(Array.isArray(stage.gateResults) && stage.gateResults.length > 0, 'its gates come from the stage record it wrote');
    assert.ok(greenFirstSpent > 0, 'the stub reports a cost, so the carry-over is visible');
    assert.equal(greenResumedResult.budget.spentUsd, Math.round(greenFirstSpent * 10_000) / 10_000);
    assert.match(greenResumedReport, new RegExp(`\\| ${STAGE} \\| green \\(before the last resume\\) \\|`));
    assert.match(greenResumedReport, /\| Stages attempted \/ green \| 1 \/ 1 \(1 green before the last resume\) \|/);
    assert.match(greenResumedReport, /across every invocation of the run/);
  });

  it('revises a green stage on the owner brief: one builder pass, then gates, judge and a new checkpoint', async () => {
    const revision = lastRunEvents(revised.runDir);
    const names = revision.map((e) => (e.event === 'wp-start' || e.event === 'wp-end' ? `${e.event}:${e.workPackageId}` : e.event === 'gate' ? `gate:${e.gate}` : e.event));
    assert.deepEqual(names.slice(0, 7), ['run-start', 'stage-start', 'gate:mcp', 'revise', 'wp-start:revise', 'wp-end:revise', 'gate:static']);
    assert.ok(names.includes('judge'));
    assert.deepEqual(names.slice(-3), ['checkpoint', 'stage-end', 'run-end']);
    const written = await readFile(path.join(revised.runDir, 'evidence', STAGE, 'REVISION-BRIEF.md'), 'utf8');
    assert.match(written, /^Revision of stage 02-brochure_site\./);
    assert.match(written, /## The owner's brief\n\nMake the home hero heading say "Ride further"\.\r?\n/);
    assert.equal(revised.exitCode, 0);
  });

  it('adds the brief\'s revise-routes to the revised stage\'s spec on a resume without inputs', async () => {
    const spec = await readJsonFile(path.join(revised.runDir, 'stages', STAGE, 'stage-spec.json')) as { routes: { routeKey: string }[] };
    assert.equal(spec.routes.filter((r) => r.routeKey === 'offers').length, 1);
  });
});

describe('a resume defaults to the scope the run recorded (D-15)', () => {
  it('records the selected stages and the run-scoping options in run.json at build start', () => {
    const [built] = scopedRecords;
    assert.deepEqual(built.stages, ['02']);
    assert.equal(built.maxFixAttempts, 1);
    assert.equal(built.maxRunBudgetUsd, 1200);
    assert.equal(built.profile, null);
    assert.equal(built.secondChannel, null);
    assert.deepEqual(built.languages, []);
    assert.equal(built.resumedAt, undefined);
  });

  it('runs only the recorded stages, with the recorded fix attempts and budget, when the resume names none', () => {
    // Without the record a resume of a --stage 02 build went on to the later stages (R2: it started stage 05).
    assert.deepEqual(scopedResult.stages.map((s) => s.id), [STAGE]);
    assert.equal(scopedResult.budget.capUsd, 1200);
    assert.equal(scopedResumedEvents.filter((e) => e.event === 'fix').length, 1);
  });

  it('never rewrites createdAt and lists every resume; an override becomes the scope', () => {
    const [built, first, second] = scopedRecords;
    assert.equal(first.createdAt, built.createdAt);
    assert.equal(second.createdAt, built.createdAt);
    assert.equal(first.resumedAt?.length, 1);
    assert.deepEqual(second.resumedAt?.slice(0, 1), first.resumedAt);
    assert.equal(second.resumedAt?.length, 2);
    assert.equal(first.maxFixAttempts, 1);
    assert.equal(second.maxFixAttempts, 0);
    assert.deepEqual(second.stages, ['02']);
  });

  it('takes each option given over the record, and keeps the stages through a one-stage revision', () => {
    const recorded = { stages: ['02', '03'], languages: ['de-DE'], secondChannel: 'regional', profile: 'dryrun', maxFixAttempts: 1, maxRunBudgetUsd: 50 };
    const plain = resolveRunScope({ mode: 'resume' }, recorded);
    assert.deepEqual([plain.stages, plain.languages, plain.secondChannel, plain.profile, plain.maxFixAttempts, plain.maxRunBudgetUsd],
      [['02', '03'], ['de-DE'], 'regional', 'dryrun', 1, 50]);
    const given = resolveRunScope({ mode: 'resume', stages: ['05'], languages: [], secondChannel: 'none', maxFixAttempts: 2 }, recorded);
    assert.deepEqual([given.stages, given.recordedStages, given.languages, given.secondChannel, given.maxFixAttempts], [['05'], ['05'], [], 'none', 2]);
    const revision = resolveRunScope({ mode: 'resume', stages: ['02'], reviseBriefPath: 'brief.md' }, recorded);
    assert.deepEqual([revision.stages, revision.recordedStages], [['02'], ['02', '03']]);
    const fresh = resolveRunScope({ mode: 'build' }, null);
    assert.deepEqual([fresh.stages, fresh.profile, fresh.fromRecord], [undefined, undefined, []]);
  });
});

describe('a resume keeps the dry-run mode the run recorded', () => {
  it('stays on the stub when the run was a dry run and the resume does not say', () => {
    // kfb resume without --dry-run must never turn a dry-run workspace into real Claude sessions.
    const options = parseBuildArguments('resume', ['demo-workspace']);
    assert.equal(options.dryRun, undefined);
    const scope = resolveRunScope(options, { dryRun: true });
    assert.equal(scope.dryRun, true);
    assert.ok(scope.fromRecord.includes('dry run'));
  });

  it('keeps a real run real, and an explicit --dry-run wins over the record', () => {
    const real = resolveRunScope(parseBuildArguments('resume', ['ws']), { dryRun: false });
    assert.equal(real.dryRun ?? false, false);
    assert.ok(!real.fromRecord.includes('dry run'));
    assert.equal(resolveRunScope(parseBuildArguments('resume', ['ws', '--dry-run']), { dryRun: false }).dryRun, true);
    // A record from before dryRun was honoured, or no record at all: the resume's own option decides.
    assert.equal(resolveRunScope({ mode: 'resume' }, null).dryRun, undefined);
    assert.equal(resolveRunScope({ mode: 'build', dryRun: true }, null).dryRun, true);
  });
});
