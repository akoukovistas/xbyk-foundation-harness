// kfb gate: the workspace's self-check (scripts/verify.ps1) runs the active stage's gates through the pipeline's
// dispatcher, with the run's pack set, environment and minor downgrade, and writes gate-<id>.json where the run does.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { runGateCommand, type GateCommandSummary } from '../../src/cli/commands/gate.ts';

const BIN = fileURLToPath(new URL('../../bin/kfb.mjs', import.meta.url));
const SECRET = 'a-management-api-secret-for-tests';
const STAGE = '02-brochure_site';

// One node gate script for every test gate: what it reports depends on its gate id (the --out file name).
const GATE_SCRIPT = `import { writeFileSync } from 'node:fs';
import path from 'node:path';
const arg = (name) => process.argv[process.argv.indexOf(name) + 1];
const out = arg('--out');
const gate = path.basename(out).replace(/^gate-/, '').replace(/\\.json$/, '');
const minor = process.argv.includes('--minor');
const findings = [];
if (gate === 'fail' || gate === 'soft') findings.push({ requirement: 'R-' + gate, severity: 'blocker', evidence: gate + ' is red', reproduce: 'node gates/' + gate + '.mjs' });
if (gate === 'env' && process.env.MANAGEMENT_API_SECRET !== ${JSON.stringify(SECRET)}) findings.push({ requirement: 'R-env', severity: 'blocker', evidence: 'the management API secret did not reach the gate', reproduce: null });
const at = new Date().toISOString();
writeFileSync(out, JSON.stringify({ gate, stageId: ${JSON.stringify(STAGE)}, startedAt: at, finishedAt: at, passed: !findings.some((f) => f.severity === 'blocker'), minor, command: 'node gates/' + gate + '.mjs', logPath: arg('--log'), findings }));
`;

const root = await mkdtemp(path.join(tmpdir(), 'kfb-gate-'));
after(() => rm(root, { recursive: true, force: true }));
const workspace = path.join(root, 'ws');
const evidence = path.join(root, 'run', 'evidence', STAGE);
const packsDir = path.join(root, 'packs');
const scriptRoot = path.join(root, 'harness');

before(async () => {
  await mkdir(path.join(workspace, '.harness'), { recursive: true });
  await mkdir(evidence, { recursive: true });
  await mkdir(path.join(scriptRoot, 'gates'), { recursive: true });
  await mkdir(path.join(packsDir, 'test.gates'), { recursive: true });
  for (const id of ['pass', 'fail', 'soft', 'env', 'after']) await writeFile(path.join(scriptRoot, 'gates', `${id}.mjs`), GATE_SCRIPT);
  const node = (id: string, needs?: string[]) => ({ runner: 'node', script: `gates/${id}.mjs`, ...(needs ? { needs } : {}) });
  await writeFile(path.join(packsDir, 'test.gates', 'pack.json'), JSON.stringify({
    schemaVersion: 1, id: 'test.gates', version: '1.0.0', title: 'Test gates',
    gates: { pass: node('pass'), fail: node('fail'), soft: node('soft'), env: node('env'), after: node('after', ['fail']), probe: { runner: 'builtin', builtin: 'probe' } },
  }));
  await writeFile(path.join(evidence, 'stage-spec.resolved.json'), JSON.stringify({ stageId: STAGE }));
  await writeFile(path.join(workspace, '.harness', 'secrets.json'), JSON.stringify({ ManagementApiSecret: SECRET }));
  await writeFile(path.join(workspace, '.harness', 'current-stage.json'), JSON.stringify({
    stageId: STAGE,
    stageNumber: '02',
    specPath: path.join(evidence, 'stage-spec.resolved.json'),
    gates: ['pass', 'env', 'fail', 'after', 'soft', 'probe'],
    minorGates: ['soft'],
    evidencePath: evidence,
    harnessRoot: scriptRoot,
    runPath: path.join(root, 'run'),
    packsDir,
    profile: null,
    gateScriptRoot: scriptRoot,
  }));
});

const fakeBuiltin = async (builtin: string, context: { gateId: string; stageId: string; logPath: string; env?: Record<string, string> }) => ({
  gate: context.gateId, stageId: context.stageId, startedAt: 'x', finishedAt: 'x', passed: true, minor: false,
  command: `builtin ${builtin} ${context.env?.MANAGEMENT_API_SECRET === SECRET ? 'with secret' : 'without secret'}`, logPath: context.logPath, findings: [],
});

const gate = (summary: GateCommandSummary, id: string) => summary.gates.find((g) => g.gate === id)!;

describe('kfb gate', () => {
  it('runs node gates with the workspace secret and writes gate-<id>.json to the stage evidence; all green is exit 0', async () => {
    const summary = await runGateCommand({ workspacePath: workspace, gateIds: ['pass', 'env', 'probe'], runBuiltinGate: fakeBuiltin });
    assert.equal(summary.error, null);
    assert.equal(summary.exitCode, 0);
    assert.equal(summary.passed, true);
    assert.equal(summary.stageId, STAGE);
    assert.deepEqual(summary.gates.map((g) => [g.gate, g.passed]), [['pass', true], ['env', true], ['probe', true]]);
    const written = JSON.parse(await readFile(path.join(evidence, 'gates', 'gate-probe.json'), 'utf8'));
    assert.equal(written.command, 'builtin probe with secret');
    assert.equal(gate(summary, 'env').resultPath, path.join(evidence, 'gates', 'gate-env.json'));
  });

  it('is exit 1 on a blocker, skips a gate whose needed gate failed, and downgrades a minor gate', async () => {
    const summary = await runGateCommand({ workspacePath: workspace, gateIds: ['fail', 'after', 'soft'], runBuiltinGate: fakeBuiltin });
    assert.equal(summary.exitCode, 1);
    assert.equal(summary.passed, false);
    assert.deepEqual(gate(summary, 'fail'), {
      gate: 'fail', passed: false, minor: false, skipped: false, skippedBecause: [], blockerCount: 1, minorCount: 0,
      resultPath: path.join(evidence, 'gates', 'gate-fail.json'),
      findings: [{ requirement: 'R-fail', severity: 'blocker', evidence: 'fail is red', reproduce: 'node gates/fail.mjs' }],
    });
    assert.deepEqual([gate(summary, 'after').skipped, gate(summary, 'after').skippedBecause, gate(summary, 'after').passed], [true, ['fail'], false]);
    const soft = gate(summary, 'soft');
    assert.deepEqual([soft.passed, soft.minor, soft.blockerCount, soft.minorCount], [true, true, 0, 1]);
    assert.match(soft.findings[0].evidence, /^\[reported as minor/);
    const skipped = JSON.parse(await readFile(path.join(evidence, 'gates', 'gate-after.json'), 'utf8'));
    assert.equal(skipped.skipped, true);
  });

  it('is exit 2 for a gate the stage does not list, and for a workspace with no active stage', async () => {
    const unknown = await runGateCommand({ workspacePath: workspace, gateIds: ['nope'], runBuiltinGate: fakeBuiltin });
    assert.equal(unknown.exitCode, 2);
    assert.match(unknown.error ?? '', /Not a gate of this stage: nope/);
    assert.equal(existsSync(path.join(evidence, 'gates', 'gate-nope.json')), false);
    const empty = path.join(root, 'empty');
    await mkdir(empty, { recursive: true });
    const none = await runGateCommand({ workspacePath: empty });
    assert.equal(none.exitCode, 2);
    assert.match(none.error ?? '', /No stage is active/);
  });

  it('prints exactly one JSON summary on stdout with --json, and exits with its exit code', async () => {
    const result = await new Promise<{ code: number | null; stdout: string }>((resolve) => {
      execFile(process.execPath, [BIN, 'gate', '--workspace', workspace, '--gate', 'pass,fail', '--json'], (error, stdout) => {
        resolve({ code: error ? (error as { code?: number }).code ?? null : 0, stdout });
      });
    });
    assert.equal(result.code, 1);
    const summary = JSON.parse(result.stdout) as GateCommandSummary;
    assert.deepEqual(Object.keys(summary), ['schemaVersion', 'workspace', 'stageId', 'passed', 'exitCode', 'error', 'gates']);
    assert.deepEqual([summary.schemaVersion, summary.exitCode, summary.passed, summary.error], [1, 1, false, null]);
    assert.deepEqual(summary.gates.map((g) => [g.gate, g.passed, g.blockerCount]), [['pass', true, 0], ['fail', false, 1]]);
    assert.deepEqual(Object.keys(summary.gates[0]), ['gate', 'passed', 'minor', 'skipped', 'skippedBecause', 'blockerCount', 'minorCount', 'resultPath', 'findings']);
  });
});
