// Gate dispatch and gate sets. Ported from the POC's scripts/tests/gate-dispatch.Tests.ps1 (a blocking node gate is
// saved and reported without the dispatcher failing, and a minor gate is downgraded) and the "Gate result shape" Its
// of scripts/tests/pipeline.Tests.ps1, plus the dispatcher's own rules: a missing checker, a gate that cannot run, the
// built-in path, and the sequential and concurrent gate sets.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

import { getJournalEvents, roundTripTimestamp } from '../../src/core/journal.ts';
import { getGateRequirementId, newGateFinding, newGateResult } from '../../src/gates/builtin/common.ts';
import { silentLogger, type PipelineContext } from '../../src/pipeline/context.ts';
import type { GateContext, GateResult } from '../../src/pipeline/contracts.ts';
import { convertToMinorResult } from '../../src/pipeline/gate-result.ts';
import { getBlockerFindings, getFixPrompt } from '../../src/pipeline/fix.ts';
import { gateSkipped, resolveNodeGateScript, runGate, runGateSet, splitGateOrder } from '../../src/pipeline/gates.ts';

// A node gate that always reports one blocker (a clean pass when FAKE_GATE_PASS=1), as in the POC's test.
const FAKE_GATE = `import { writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
const out = args[args.indexOf('--out') + 1];
const minor = args.includes('--minor');
const pass = process.env.FAKE_GATE_PASS === '1';
const findings = pass ? [] : [{ requirement: 'fake requirement', severity: minor ? 'minor' : 'blocker', evidence: 'fake evidence', reproduce: 'node fake-gate.mjs' }];
const result = { gate: 'fake', stageId: '02-brochure_site', startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(),
  passed: pass || minor, command: 'node fake-gate.mjs', logPath: null, findings };
writeFileSync(out, JSON.stringify(result, null, 2));
process.exit(result.passed ? 0 : 1);
`;
// A gate that crashes before writing a result.
const BROKEN_GATE = `console.log('about to fail'); process.exit(2);\n`;
// A gate that ignores --minor and blocks anyway.
const STUBBORN_GATE = FAKE_GATE.replace("severity: minor ? 'minor' : 'blocker'", "severity: 'blocker'").replace('passed: pass || minor', 'passed: pass');

let sandbox: string;
let workspace: string;
let specPath: string;
const noBuiltin = async (): Promise<GateResult> => { throw new Error('not a built-in gate'); };

before(async () => {
  sandbox = await mkdtemp(path.join(tmpdir(), 'kfb-gates-'));
  workspace = path.join(sandbox, 'workspace');
  await mkdir(path.join(sandbox, 'gates'), { recursive: true });
  await mkdir(workspace, { recursive: true });
  specPath = path.join(sandbox, 'stage-spec.resolved.json');
  await writeFile(specPath, JSON.stringify({ stageId: '02-brochure_site', acceptance: [] }));
  await writeFile(path.join(sandbox, 'gates', 'fake.mjs'), FAKE_GATE);
  await writeFile(path.join(sandbox, 'gates', 'broken.mjs'), BROKEN_GATE);
  await writeFile(path.join(sandbox, 'gates', 'stubborn.mjs'), STUBBORN_GATE);
});
after(() => rm(sandbox, { recursive: true, force: true }));

const nodeGate = (gateId: string, minor = false, script = `gates/${gateId}.mjs`) => runGate({
  gateId, stageId: '02-brochure_site', specPath, workspacePath: workspace, outPath: path.join(sandbox, 'out', `gate-${gateId}-${minor}.json`),
  minor, definition: { runner: 'node', script }, scriptRoot: sandbox, runBuiltinGate: noBuiltin,
});

const readSaved = async (gateId: string, minor = false) => JSON.parse(await readFile(path.join(sandbox, 'out', `gate-${gateId}-${minor}.json`), 'utf8')) as GateResult;

describe('runGate with a node gate (Invoke-StageGate.ps1)', () => {
  it('saves a blocking result without failing itself', async () => {
    const result = await nodeGate('fake');
    assert.equal(result.passed, false);
    const saved = await readSaved('fake');
    assert.equal(saved.passed, false);
    assert.equal(saved.findings.length, 1);
    assert.equal(saved.findings[0].severity, 'blocker');
  });

  it('downgrades the result to minor when the stage lists the gate as minor', async () => {
    const saved = await nodeGate('fake', true).then(() => readSaved('fake', true));
    assert.equal(saved.passed, true);
    assert.equal(saved.minor, true);
    assert.equal(saved.findings[0].severity, 'minor');
    assert.match(saved.findings[0].evidence, /^\[reported as minor: this gate is in the stage's MinorGates\] fake evidence$/);
  });

  it('downgrades a gate that ignores --minor', async () => {
    const result = await nodeGate('stubborn', true);
    assert.equal(result.passed, true);
    assert.equal(result.findings[0].severity, 'minor');
  });

  it('passes a clean gate', async () => {
    process.env.FAKE_GATE_PASS = '1';
    try {
      const result = await nodeGate('fake');
      assert.equal(result.passed, true);
      assert.deepEqual(result.findings, []);
    } finally {
      delete process.env.FAKE_GATE_PASS;
    }
  });

  it('records a gate that exits 2 without a result as a blocker with the tail of its log', async () => {
    const result = await nodeGate('broken');
    assert.equal(result.passed, false);
    assert.equal(result.findings[0].requirement, 'gate broken executable');
    assert.match(result.findings[0].evidence, /^The gate script exited 2 without a usable result\. [\s\S]*about to fail/);
  });

  it('does not judge a gate that exits 1 without a result on an earlier pass\'s file (POC #9 item 6, D-29)', async () => {
    await writeFile(path.join(sandbox, 'gates', 'quitter.mjs'), 'process.exit(1);\n');
    await mkdir(path.join(sandbox, 'out'), { recursive: true });
    const stale = newGateResult({ gate: 'quitter', stageId: '02-brochure_site', startedAt: roundTripTimestamp(), command: 'earlier pass', logPath: 'earlier.log', findings: [] });
    await writeFile(path.join(sandbox, 'out', 'gate-quitter-false.json'), JSON.stringify(stale));
    const result = await nodeGate('quitter');
    assert.equal(result.passed, false);
    assert.equal(result.findings[0].requirement, 'gate quitter executable');
    assert.match(result.findings[0].evidence, /^The gate script exited 1 without a usable result/);
  });

  it('records a gate whose script does not exist as passed with a minor finding', async () => {
    const result = await nodeGate('unwritten', false, 'gates/unwritten.mjs');
    assert.equal(result.passed, true);
    assert.equal(result.findings[0].requirement, 'gate unwritten checker exists');
    assert.equal(result.findings[0].severity, 'minor');
    assert.equal(result.command, 'node gates/unwritten.mjs (missing)');
  });

  it('falls back to gates/<id>.mjs and the ci-xml alias when the declared script is missing', () => {
    assert.equal(resolveNodeGateScript('fake', sandbox, 'gates/nope.mjs'), path.join(sandbox, 'gates', 'fake.mjs'));
    assert.equal(resolveNodeGateScript('ci-xml', sandbox), null);
  });
});

describe('runGate with a built-in gate', () => {
  it('runs the built-in, downgrades it when minor and saves it', async () => {
    let seen: GateContext | null = null;
    const outPath = path.join(sandbox, 'out', 'gate-build.json');
    const result = await runGate({
      gateId: 'build', stageId: '02-brochure_site', specPath, workspacePath: workspace, outPath, minor: true,
      definition: { runner: 'builtin', builtin: 'build' }, env: { MANAGEMENT_API_SECRET: 's' }, scriptRoot: sandbox,
      runBuiltinGate: async (builtin, context) => {
        seen = context;
        assert.equal(builtin, 'build');
        return newGateResult({ gate: 'build', stageId: context.stageId, startedAt: roundTripTimestamp(), command: 'dotnet build', logPath: context.logPath,
          findings: [newGateFinding('The solution builds', 'blocker', 'error CS0103')] });
      },
    });
    assert.equal(seen!.logPath, path.join(sandbox, 'out', 'build.log'));
    assert.deepEqual(seen!.env, { MANAGEMENT_API_SECRET: 's' });
    assert.equal(result.passed, true);
    assert.equal(result.minor, true);
    assert.equal(JSON.parse(await readFile(outPath, 'utf8')).findings[0].severity, 'minor');
  });
});

describe('gate result shape', () => {
  it('passes when no finding is a blocker', () => {
    assert.equal(newGateResult({ gate: 'build', stageId: '02', startedAt: roundTripTimestamp(), command: '', logPath: '', findings: [newGateFinding('r', 'minor', 'e')] }).passed, true);
  });

  it('fails on a single blocker', () => {
    const findings = [newGateFinding('r', 'minor', 'e'), newGateFinding('r2', 'blocker', 'e2')];
    assert.equal(newGateResult({ gate: 'build', stageId: '02', startedAt: roundTripTimestamp(), command: '', logPath: '', findings }).passed, false);
  });

  it('carries the contract fields', () => {
    const result = newGateResult({ gate: 'ci-xml', stageId: '02', startedAt: roundTripTimestamp(), command: 'node gates/ci-repo.mjs', logPath: 'x.log', findings: [] });
    for (const field of ['gate', 'stageId', 'startedAt', 'finishedAt', 'passed', 'command', 'logPath', 'findings']) assert.ok(field in result, field);
  });

  it('takes the acceptance id from the spec for its gate, else the fallback sentence', () => {
    assert.equal(getGateRequirementId({ acceptance: [{ id: 'A-02-02', gate: 'ci-xml' }] }, 'ci-xml', 'fallback'), 'A-02-02');
    assert.equal(getGateRequirementId({ acceptance: [] }, 'ci-xml', 'fallback'), 'fallback');
  });

  it('a minor result always passes and keeps every finding', () => {
    const minor = convertToMinorResult({ gate: 'smoke', passed: false, findings: [{ requirement: 'r', severity: 'blocker', evidence: 'e' }] });
    assert.equal(minor.passed, true);
    assert.equal(minor.minor, true);
    assert.equal(minor.findings[0].reproduce, null);
  });
});

describe('runGateSet (Invoke-GateSet)', () => {
  const context = (runDir: string, results: Record<string, boolean>, needs: Record<string, string[]> = {}): PipelineContext => ({
    runDir, workspacePath: workspace, workspaceInfo: {}, managementApiSecret: 'secret', harnessRoot: sandbox, gateScriptRoot: sandbox,
    packSet: {
      packs: [], stages: [], maxRunBudgetUsd: 0, profile: null, warnings: [],
      gates: Object.fromEntries(Object.keys(results).map((id) => [id, { runner: 'builtin' as const, builtin: id, packId: 'p', parallel: id.startsWith('p'), ...(needs[id] ? { needs: needs[id] } : {}) }])),
    },
    manifestLabel: 'packs', dryRun: true, idleTimeoutMinutes: 0, rateLimitRetries: 0, rateLimitBackoffMinutes: [0], noJudge: false,
    workspaceSide: {
      provisionWorkspace: async () => { throw new Error('unused'); },
      saveStageCheckpoint: async () => { throw new Error('unused'); },
      site: { startSite: async () => ({ running: true, pid: null, url: null, healthy: true }), stopSite: async () => ({ running: false, pid: null, url: null, healthy: false }), restartSite: async () => ({ running: true, pid: null, url: null, healthy: true }), getSiteStatus: async () => ({ running: true, pid: null, url: null, healthy: true }) },
      linkBuildResources: async () => false,
      runBuiltinGate: async (builtin, ctx) => newGateResult({ gate: builtin, stageId: ctx.stageId, startedAt: roundTripTimestamp(), command: '', logPath: ctx.logPath,
        findings: results[builtin] ? [] : [newGateFinding(`${builtin} works`, 'blocker', 'no')] }),
    },
    log: silentLogger, sleep: async () => {}, spent: { usd: 0 },
  });

  it('runs every sequential gate in order past a failure and journals each (D-14)', async () => {
    const runDir = path.join(sandbox, 'run-seq');
    const ctx = context(runDir, { static: false, build: true, unit: false, boot: true });
    const results = await runGateSet(ctx, { gateIds: ['static', 'build', 'unit', 'boot'], stageId: '02', specPath, evidencePath: path.join(runDir, 'evidence') });
    assert.deepEqual(results.map((r) => [r.gate, r.passed]), [['static', false], ['build', true], ['unit', false], ['boot', true]]);
    assert.deepEqual(getJournalEvents(runDir, { event: 'gate' }).map((e) => [e.gate, e.passed, e.blockerCount]),
      [['static', false, 1], ['build', true, 0], ['unit', false, 1], ['boot', true, 0]]);
  });

  it('skips the gates that need a failed gate, transitively, and reports them as skipped, not passed (D-14)', async () => {
    const runDir = path.join(sandbox, 'run-needs');
    const evidencePath = path.join(runDir, 'evidence');
    const ctx = context(runDir, { static: false, build: false, 'ci-xml': false, boot: true, smoke: true }, { boot: ['build'], smoke: ['boot'] });
    const results = await runGateSet(ctx, { gateIds: ['static', 'build', 'ci-xml', 'boot', 'smoke'], stageId: '02', specPath, evidencePath });
    assert.deepEqual(results.map((r) => [r.gate, r.passed, r.skipped ?? false]),
      [['static', false, false], ['build', false, false], ['ci-xml', false, false], ['boot', false, true], ['smoke', false, true]]);
    assert.deepEqual(results.filter(gateSkipped).map((r) => [r.gate, r.skippedBecause]), [['boot', ['build']], ['smoke', ['boot']]]);
    // Every gate that could run contributed its blockers.
    assert.deepEqual(getBlockerFindings(results).map((b) => b.requirement), ['static works', 'build works', 'ci-xml works']);
    const events = getJournalEvents(runDir, { event: 'gate' });
    assert.deepEqual(events.map((e) => [e.gate, e.passed, e.skipped ?? false]),
      [['static', false, false], ['build', false, false], ['ci-xml', false, false], ['boot', false, true], ['smoke', false, true]]);
    assert.deepEqual(events[4].skippedBecause, ['boot']);
    const saved = JSON.parse(await readFile(path.join(evidencePath, 'gates', 'gate-smoke.json'), 'utf8')) as GateResult;
    assert.equal(saved.skipped, true);
    assert.equal(saved.passed, false);
    assert.deepEqual(saved.findings, []);
  });

  it('skips a parallel gate whose needed sequential gate did not pass, and runs the others together (D-14)', async () => {
    const runDir = path.join(sandbox, 'run-par-needs');
    const evidencePath = path.join(runDir, 'evidence');
    const ctx = context(runDir, { build: true, boot: false, pa: true, pb: true }, { pa: ['boot'] });
    const earlier = await runGateSet(ctx, { gateIds: ['build', 'boot'], stageId: '02', specPath, evidencePath });
    const results = await runGateSet(ctx, { gateIds: ['pa', 'pb'], stageId: '02', specPath, evidencePath, concurrent: true, earlier });
    assert.deepEqual(results.map((r) => [r.gate, r.passed, r.skipped ?? false]), [['pa', false, true], ['pb', true, false]]);
  });

  it('a needed gate that did not run in the pass, or that is minor, constrains nothing', async () => {
    const runDir = path.join(sandbox, 'run-needs-absent');
    const ctx = context(runDir, { build: false, smoke: true }, { smoke: ['boot', 'build'] });
    const results = await runGateSet(ctx, { gateIds: ['build', 'smoke'], stageId: '02', specPath, evidencePath: path.join(runDir, 'evidence'), minorGates: ['build'] });
    assert.deepEqual(results.map((r) => [r.gate, r.passed, r.skipped ?? false]), [['build', true, false], ['smoke', true, false]]);
  });

  it('the fix brief names the skipped gates only when there are any', () => {
    const blockers = [{ requirement: 'The solution builds', evidence: 'CS0103', reproduce: 'dotnet build', source: 'gate build (log: x)' }];
    assert.doesNotMatch(getFixPrompt(blockers, '02-brochure_site', 1), /Not checked yet/);
    const brief = getFixPrompt(blockers, '02-brochure_site', 1, [{ gate: 'boot', because: ['build'] }, { gate: 'smoke', because: ['boot'] }]);
    assert.match(brief, /^Not checked yet, because a gate they need did not pass: boot \(needs build\), smoke \(needs boot\)\. The harness runs them in the next pass/m);
    assert.match(brief, /-Gate build >/);
  });

  it('runs read-only gates together, in gate order and without journal events', async () => {
    const runDir = path.join(sandbox, 'run-par');
    const ctx = context(runDir, { pa: true, pb: false, pc: true });
    const results = await runGateSet(ctx, { gateIds: ['pa', 'pb', 'pc'], stageId: '02', specPath, evidencePath: path.join(runDir, 'evidence'), concurrent: true, minorGates: ['pb'] });
    assert.deepEqual(results.map((r) => [r.gate, r.passed]), [['pa', true], ['pb', true], ['pc', true]]);
    assert.equal(getJournalEvents(runDir, { event: 'gate' }).length, 0);
  });

  it('runs a single read-only gate the sequential way', async () => {
    const runDir = path.join(sandbox, 'run-one');
    await runGateSet(context(runDir, { pa: true }), { gateIds: ['pa'], stageId: '02', specPath, evidencePath: path.join(runDir, 'evidence'), concurrent: true });
    assert.equal(getJournalEvents(runDir, { event: 'gate' }).length, 1);
  });

  it('refuses a gate no pack declares', async () => {
    const runDir = path.join(sandbox, 'run-unknown');
    await assert.rejects(runGateSet(context(runDir, {}), { gateIds: ['ghost'], stageId: '02', specPath, evidencePath: runDir }), /not declared by any pack/);
  });

  it('splits a stage gate order into sequential gates and the parallel ones', () => {
    const gates = { build: { runner: 'builtin' as const }, e2e: { runner: 'builtin' as const, parallel: true }, smoke: { runner: 'node' as const }, design: { runner: 'node' as const, parallel: true } };
    assert.deepEqual(splitGateOrder(['build', 'e2e', 'smoke', 'design'], gates), { sequential: ['build', 'smoke'], parallel: ['e2e', 'design'] });
  });
});
