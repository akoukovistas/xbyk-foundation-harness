// The build around the stages (build.ps1): stage inputs, run conditions, a harness error, the report and the CLI.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

import { buildCommand, parseBuildArguments } from '../../src/cli/commands/build.ts';
import { getJournalEvents } from '../../src/core/journal.ts';
import { loadPackSet, REPO_ROOT } from '../../src/packs/loader.ts';
import { silentLogger, type PipelineContext } from '../../src/pipeline/context.ts';
import { roundHalfEven } from '../../src/pipeline/numbers.ts';
import { describeCondition, evaluateCondition, getStageInputPath, runStagePipeline } from '../../src/pipeline/pipeline.ts';
import { copyStageInput, resolveLicenseFile, runBuild } from '../../src/pipeline/run.ts';
import { buildReport } from '../../src/report/build-report.ts';
import { fakeWorkspaceSide } from './fakes.ts';

const root = await mkdtemp(path.join(tmpdir(), 'kfb-run-'));
after(() => rm(root, { recursive: true, force: true }));

async function stageFolder(dir: string, stageId: string) {
  await mkdir(path.join(dir, 'build_resources'), { recursive: true });
  await writeFile(path.join(dir, 'stage-spec.json'), JSON.stringify({ stageId }));
  await writeFile(path.join(dir, 'build_resources', 'note.md'), stageId);
}

describe('copyStageInput (Copy-StageInput)', () => {
  it('copies one stage folder, or every stage folder of a folder, under its stage id', async () => {
    const single = path.join(root, 'single');
    await stageFolder(single, '02-brochure_site');
    const set = path.join(root, 'set');
    await stageFolder(path.join(set, 'a'), '02-brochure_site');
    await stageFolder(path.join(set, 'b'), '04-multi_channel');
    await mkdir(path.join(set, 'not-a-stage'));

    assert.deepEqual(await copyStageInput(single, path.join(root, 'r1'), [], silentLogger), ['02-brochure_site']);
    assert.equal(await readFile(path.join(root, 'r1', '02-brochure_site', 'build_resources', 'note.md'), 'utf8'), '02-brochure_site');
    assert.deepEqual(await copyStageInput(set, path.join(root, 'r2'), ['02-brochure_site'], silentLogger), ['04-multi_channel']);
    assert.deepEqual(await readdir(path.join(root, 'r2')), ['04-multi_channel']);
  });

  it('refuses a folder with no stage-spec.json and a spec with no stageId', async () => {
    const empty = path.join(root, 'empty');
    await mkdir(empty);
    await assert.rejects(copyStageInput(empty, path.join(root, 'r3'), [], silentLogger), /No stage-spec\.json found/);
    const noId = path.join(root, 'no-id');
    await mkdir(noId);
    await writeFile(path.join(noId, 'stage-spec.json'), '{}');
    await assert.rejects(copyStageInput(noId, path.join(root, 'r4'), [], silentLogger), /has no stageId/);
  });
});

describe('stage conditions and inputs', () => {
  it('runs a languages stage only when the owner gave extra languages', () => {
    const when = { fact: 'run.languages.extra' as const, nonEmpty: true };
    assert.equal(evaluateCondition(when, { languages: [] }), false);
    assert.equal(evaluateCondition(when, { languages: ['de-DE'] }), true);
    assert.equal(evaluateCondition({ always: true }, { languages: [] }), true);
    assert.equal(evaluateCondition({ never: true }, { languages: ['de-DE'] }), false);
    assert.equal(evaluateCondition({ fact: 'run.secondChannel' }, { languages: [], secondChannel: 'none' }), false);
    assert.equal(evaluateCondition({ all: [{ always: true }, { not: { fact: 'run.secondChannel' } }] }, { languages: [] }), true);
    assert.equal(describeCondition(when), 'RunWhen=Languages');
  });

  it('finds a stage input folder by its number and refuses an ambiguous one', async () => {
    const runDir = path.join(root, 'inputs-run');
    await mkdir(path.join(runDir, 'stages', '02-brochure_site'), { recursive: true });
    assert.equal(await getStageInputPath(runDir, '02'), path.join(runDir, 'stages', '02-brochure_site'));
    assert.equal(await getStageInputPath(runDir, '03'), null);
    await mkdir(path.join(runDir, 'stages', '02-other'));
    await assert.rejects(getStageInputPath(runDir, '02'), /Ambiguous stage inputs for 02/);
  });

  it('skips a stage whose inputs are optional and absent (inputs older than the forms stage), and stops on any other', async () => {
    const runDir = path.join(root, 'optional-inputs-run');
    await mkdir(path.join(runDir, 'stages'), { recursive: true });
    const packSet = await loadPackSet();
    const ctx = { runDir, packSet, manifestLabel: 'packs', log: silentLogger, spent: { usd: 0 } } as unknown as PipelineContext;
    const result = await runStagePipeline(ctx, { stages: ['07'], facts: { languages: [] }, resume: false, maxRunBudgetUsd: 1200 });
    assert.deepEqual(result.stages, [{ id: '07-forms', outcome: 'skipped', reason: 'no stage inputs (they were prepared before this stage existed)' }]);
    await assert.rejects(runStagePipeline(ctx, { stages: ['05'], facts: { languages: [] }, resume: false, maxRunBudgetUsd: 1200 }), /No stage inputs for 05-integrations/);
  });

  it('rounds the way .NET Math.Round does', () => {
    assert.equal(roundHalfEven(0.42 * 8, 4), 3.36);
    assert.equal(roundHalfEven(2.5), 2);
    assert.equal(roundHalfEven(3.5), 4);
    assert.equal(roundHalfEven(650 * 0.4, 2), 260);
  });
});

describe('a run that stops on a harness error', async () => {
  const fake = fakeWorkspaceSide({ root, gates: {}, allowedTools: [], mcpServers: [], stepOneEvents: [] });
  const outcome = await runBuild({
    mode: 'build', buildResourcesPath: path.join(REPO_ROOT, 'fixtures', 'demo-3page'), projectName: 'Demo', dryRun: true, profile: 'dryrun',
    runsRoot: path.join(root, 'runs'), workspaceRoot: root, workspaceSide: fake.side, log: silentLogger, heartbeat: false, xperienceVersion: '31.10.1',
    preflight: async () => { throw new Error('Preflight failed: 1 blocking problem(s) - Xperience license.'); },
  });

  it('exits 2, journals the interruption and still writes the result, the report and run-end', async () => {
    assert.equal(outcome.exitCode, 2);
    assert.equal(outcome.result.finalOutcome, 'error');
    assert.equal(outcome.result.failureReason, 'Preflight failed: 1 blocking problem(s) - Xperience license.');
    assert.deepEqual(getJournalEvents(outcome.runDir).map((e) => e.event), ['run-start', 'interrupted', 'run-end']);
    const report = await readFile(outcome.reportPath, 'utf8');
    assert.match(report, /^# Build report - Demo\n/);
    assert.match(report, /\*\*Why it is not green:\*\* Preflight failed/);
    assert.match(report, /- The run was interrupted: Preflight failed/);
  });
});

describe('the run folder: --run-id and the runs root', async () => {
  const fake = fakeWorkspaceSide({ root, gates: {}, allowedTools: [], mcpServers: [], stepOneEvents: [] });
  const base = {
    mode: 'build' as const, buildResourcesPath: path.join(REPO_ROOT, 'fixtures', 'demo-3page'), projectName: 'Demo', dryRun: true, profile: 'dryrun',
    runsRoot: path.join(root, 'runs-id'), workspaceRoot: root, workspaceSide: fake.side, log: silentLogger, heartbeat: false, xperienceVersion: '31.10.1',
    preflight: async () => { throw new Error('stop after the run folder'); },
  };
  const outcome = await runBuild({ ...base, runId: 'detached-1' });

  it('uses the given run id under the runs root, and refuses to start a new build in a run that has a journal', async () => {
    assert.equal(outcome.runDir, path.join(root, 'runs-id', 'detached-1'));
    await assert.rejects(runBuild({ ...base, runId: 'detached-1' }), /already has a journal/);
    await assert.rejects(runBuild({ ...base, runId: '../up' }), /--run-id/);
  });
});

describe('buildReport (New-BuildReport.ps1)', () => {
  it('reports stages, gates, judges and acceptance status from the evidence', async () => {
    const runDir = path.join(root, 'report-run');
    const evidence = path.join(runDir, 'evidence', '02-brochure_site');
    await mkdir(evidence, { recursive: true });
    await writeFile(path.join(evidence, 'stage-spec.resolved.json'), JSON.stringify({ acceptance: [
      { id: 'A-1', gate: 'build', text: 'It builds' }, { id: 'A-2', gate: 'smoke', text: 'Routes answer' },
      { id: 'A-3', gate: 'judge', text: 'Copy from content items' }, { id: 'A-4', gate: 'e2e', text: 'E2E passes' },
    ] }));
    await writeFile(path.join(evidence, 'judge-static-1.json'), JSON.stringify({ checkedRequirements: [{ id: 'A-3', status: 'met' }] }));
    const resultPath = path.join(runDir, 'build-result.json');
    await writeFile(resultPath, JSON.stringify({
      runId: 'r', projectName: 'Demo', runPath: runDir, workspacePath: 'C:\\ws', dryRun: true, finalOutcome: 'pass', finishedAtUtc: '2026-10-20T09:00:41.6415047+00:00',
      budget: { spentUsd: 3.36, capUsd: 1200 }, harnessCommit: 'abc', claudeVersion: 'stub', failureReason: null,
      stages: [{ id: '02-brochure_site', outcome: 'green', fixAttempts: 0, costUsd: 2.94, stageSeconds: 90, commit: 'c0ffee', evidencePath: evidence,
        gateResults: [{ gate: 'build', passed: true, minor: false }, { gate: 'smoke', passed: true, minor: true }],
        judges: [{ kind: 'static', verdict: 'pass', blockerCount: 0 }], workPackages: [{ id: '02.1', outcome: 'completed', terminalStateClass: 'completed', sessionId: 's', seconds: 1.2, costUsd: 0.42 }] }],
    }));
    const report = await readFile(await buildReport(resultPath, path.join(runDir, 'BUILD-REPORT.md')), 'utf8');
    assert.match(report, /Run `r`, finished 2026-10-20 09:00:41Z\./);
    assert.match(report, /> \*\*Dry run\.\*\*/);
    assert.match(report, /\| Cost \| 3\.36 USD of a 1200 USD cap \|/);
    assert.match(report, /\| 02-brochure_site \| green \| build, smoke \(advisory\) \| static: pass \(0\) \| 0 \| 2\.94 \| 1\.5 \| c0ffee \|/);
    assert.match(report, /\| A-1 \| It builds \| build \| met \(gate passed\) \|/);
    assert.match(report, /\| A-2 \| Routes answer \| smoke \| not established \(the gate is advisory for this stage\) \|/);
    assert.match(report, /\| A-3 \| Copy from content items \| judge \| met \|/);
    assert.match(report, /\| A-4 \| E2E passes \| e2e \| not established \(the gate did not run\) \|/);
    assert.match(report, /## Needs a human\n\nNothing\./);
  });

  it('after a resume: skipped stages show their reason, not a review item, and only the last invocation\'s interruptions count', async () => {
    const runDir = path.join(root, 'report-resumed');
    await mkdir(runDir, { recursive: true });
    const journal = [
      { event: 'run-start' }, { event: 'interrupted', reason: 'Preflight failed: 1 blocking problem(s) - Xperience license.' }, { event: 'run-end' },
      { event: 'run-start' }, { event: 'run-end' },
    ].map((e, i) => JSON.stringify({ at: `2026-11-30T10:0${i}:00Z`, stageId: '', workPackageId: '', processId: 1, ...e }));
    await writeFile(path.join(runDir, 'run-journal.jsonl'), `${journal.join('\n')}\n`);
    const resultPath = path.join(runDir, 'build-result.json');
    await writeFile(resultPath, JSON.stringify({
      runId: 'r', projectName: 'Demo', runPath: runDir, workspacePath: 'C:\\ws', dryRun: false, finalOutcome: 'pass', finishedAtUtc: '2026-11-30T11:54:45Z',
      budget: { spentUsd: 133.34, capUsd: 1200 }, harnessCommit: 'abc', claudeVersion: '2', failureReason: null,
      stages: [
        { id: '02-brochure_site', outcome: 'green', earlier: true, costUsd: 75.14, stageSeconds: 600, commit: 'a', gateResults: [{ gate: 'design', passed: true }] },
        { id: '06-admin_localization', outcome: 'skipped', reason: 'no administration language' },
        { id: '07-forms', outcome: 'green', costUsd: 30.25, stageSeconds: 600, commit: 'b' },
      ],
    }));
    const report = await readFile(await buildReport(resultPath, path.join(runDir, 'BUILD-REPORT.md')), 'utf8');
    assert.match(report, /\| Stages attempted \/ green \| 2 \/ 2 \(1 green before the last resume\) \|/);
    assert.match(report, /\| Cost \| 133\.34 USD of a 1200 USD cap, across every invocation of the run \|/);
    assert.match(report, /\| 02-brochure_site \| green \(before the last resume\) \| design \|/);
    assert.match(report, /\| 06-admin_localization \| skipped: no administration language \|/);
    assert.match(report, /## Needs a human\n\nNothing\./);
  });

  it('reports a gate skipped because a gate it needs failed as skipped, not failed or met (D-14)', async () => {
    const runDir = path.join(root, 'report-skipped');
    const evidence = path.join(runDir, 'evidence', '02-brochure_site');
    await mkdir(evidence, { recursive: true });
    await writeFile(path.join(evidence, 'stage-spec.resolved.json'), JSON.stringify({ acceptance: [
      { id: 'A-1', gate: 'build', text: 'It builds' }, { id: 'A-2', gate: 'smoke', text: 'Routes answer' },
    ] }));
    const resultPath = path.join(runDir, 'build-result.json');
    await writeFile(resultPath, JSON.stringify({
      runId: 'r', projectName: 'Demo', runPath: runDir, dryRun: false, finalOutcome: 'fail', budget: { spentUsd: 1, capUsd: 10 },
      stages: [{ id: '02-brochure_site', outcome: 'failed', fixAttempts: 2, costUsd: 1, stageSeconds: 60, commit: null, evidencePath: evidence,
        gateResults: [{ gate: 'build', passed: false, minor: false }, { gate: 'smoke', passed: false, minor: false, skipped: true, skippedBecause: ['boot'] }],
        judges: [], workPackages: [] }],
    }));
    const report = await readFile(await buildReport(resultPath, path.join(runDir, 'BUILD-REPORT.md')), 'utf8');
    assert.match(report, /\| 02-brochure_site \| failed \| build FAIL, smoke \(skipped\) \|/);
    assert.match(report, /\| A-1 \| It builds \| build \| unmet \(gate failed\) \|/);
    assert.match(report, /\| A-2 \| Routes answer \| smoke \| not established \(the gate was skipped: boot did not pass\) \|/);
  });
});

describe('kfb build and kfb resume arguments', () => {
  it('maps the options onto a run', () => {
    const options = parseBuildArguments('build', ['--inputs', 'in', '--project', 'Demo', '--stage', '02', '--stage', '03', '--languages', 'de-DE,cs-CZ', '--dry-run', '--profile', 'dryrun', '--max-fix-attempts', '1', '--effort', 'max']);
    assert.equal(options.buildResourcesPath, 'in');
    assert.deepEqual(options.stages, ['02', '03']);
    assert.deepEqual(options.languages, ['de-DE', 'cs-CZ']);
    assert.equal(options.dryRun, true);
    assert.equal(options.maxFixAttempts, 1);
    assert.equal(options.effort, 'max');
    const resume = parseBuildArguments('resume', ['C:\\xbyk-builds\\demo', '--stage', '02', '--revise-brief', 'brief.md']);
    assert.equal(resume.workspacePath, 'C:\\xbyk-builds\\demo');
    assert.equal(resume.reviseBriefPath, 'brief.md');
  });

  it('refuses invalid options', () => {
    assert.throws(() => parseBuildArguments('build', ['--effort', 'huge']), /--effort must be one of/);
    assert.throws(() => parseBuildArguments('build', ['--max-fix-attempts', '11']), /from 0 to 10/);
    assert.throws(() => parseBuildArguments('build', ['--revise-brief', 'b.md']), /use kfb resume/);
    assert.throws(() => parseBuildArguments('resume', []), /exactly one workspace path/);
    assert.throws(() => parseBuildArguments('build', ['--bogus']), /Unknown option/);
  });

  it('is a harness error without inputs or a project name', async () => {
    const original = console.error;
    console.error = () => {};
    try {
      assert.equal(await buildCommand('build', ['--project', 'Demo']), 2);
      assert.equal(await buildCommand('build', ['--inputs', 'x', '--project', 'lowercase']), 2);
    } finally {
      console.error = original;
    }
  });
});

describe('the licence path', () => {
  it('takes --license, then XBYK_LICENSE_FILE, then the workspace a resume continues', () => {
    const workspace = { licenseFile: 'C:\licences\recorded.txt' };
    assert.equal(resolveLicenseFile('given.txt', 'env.txt', workspace), 'given.txt');
    assert.equal(resolveLicenseFile(undefined, 'env.txt', workspace), 'env.txt');
    assert.equal(resolveLicenseFile(undefined, undefined, workspace), 'C:\licences\recorded.txt');
    assert.equal(resolveLicenseFile(undefined, '', workspace), 'C:\licences\recorded.txt');
    assert.equal(resolveLicenseFile(undefined, undefined, null), '');
  });
});
