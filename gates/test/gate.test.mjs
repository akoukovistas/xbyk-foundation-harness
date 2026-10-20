import assert from 'node:assert/strict';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import { runGate, finding, acceptanceFor, requirementFor, severityFor } from '../lib/gate.mjs';
import { workspace, spec, writeSpec, argv } from './helpers/fixture.mjs';

const passing = [{ id: 'ok', requirement: 'nothing is wrong', run: () => [] }];
const failing = [
  {
    id: 'broken',
    requirement: 'something is wrong',
    run: () => [finding({ requirement: 'A-02-01', severity: 'blocker', evidence: 'it is broken' })],
  },
];
const warning = [
  {
    id: 'odd',
    requirement: 'something is odd',
    run: () => [finding({ requirement: 'it is odd', severity: 'minor', evidence: 'odd but not broken' })],
  },
];
const throwing = [
  {
    id: 'explodes',
    requirement: 'the gate can run',
    run: () => {
      throw new Error('the tool is not installed');
    },
  },
];

test('a gate with no finding exits 0 and writes the contract JSON shape', async () => {
  const dir = await workspace();
  const specPath = await writeSpec(await spec());
  const out = path.join(dir, 'gate-test.json');
  const { result, exitCode } = await runGate({ gate: 'static', checks: passing, argv: argv(specPath, dir, ['--out', out]) });
  assert.equal(exitCode, 0);
  assert.equal(result.passed, true);
  const written = JSON.parse(await readFile(out, 'utf8'));
  assert.deepEqual(Object.keys(written).sort(), ['command', 'findings', 'finishedAt', 'gate', 'logPath', 'passed', 'stageId', 'startedAt']);
  assert.equal(written.gate, 'static');
  assert.equal(written.stageId, '02-brochure_site');
});

test('a blocker exits 1 and the finding keeps its check id', async () => {
  const dir = await workspace();
  const specPath = await writeSpec(await spec());
  const { result, exitCode } = await runGate({ gate: 'static', checks: failing, argv: argv(specPath, dir) });
  assert.equal(exitCode, 1);
  assert.equal(result.passed, false);
  assert.equal(result.findings[0].check, 'broken');
  assert.equal(result.findings[0].requirement, 'A-02-01');
});

test('a minor finding alone still passes', async () => {
  const dir = await workspace();
  const specPath = await writeSpec(await spec());
  const { result, exitCode } = await runGate({ gate: 'static', checks: warning, argv: argv(specPath, dir) });
  assert.equal(exitCode, 0);
  assert.equal(result.passed, true);
  assert.equal(result.findings.length, 1);
});

test('a check that throws is a gate execution failure, exit 2, and says so in the finding', async () => {
  const dir = await workspace();
  const specPath = await writeSpec(await spec());
  const { result, exitCode } = await runGate({ gate: 'smoke', checks: throwing, argv: argv(specPath, dir) });
  assert.equal(exitCode, 2);
  assert.equal(result.findings[0].requirement, 'gate smoke executable');
  assert.match(result.findings[0].evidence, /the tool is not installed/);
});

test('a missing --workspace is exit 2, not a crash', async () => {
  const specPath = await writeSpec(await spec());
  const { result, exitCode } = await runGate({ gate: 'static', checks: passing, argv: ['--spec', specPath] });
  assert.equal(exitCode, 2);
  assert.match(result.findings[0].evidence, /--spec and --workspace are both required/);
});

test('a spec that is not JSON is exit 2', async () => {
  const dir = await workspace();
  const { exitCode } = await runGate({ gate: 'static', checks: passing, argv: argv(path.join(dir, 'Acme.Web', 'Program.cs'), dir) });
  assert.equal(exitCode, 2);
});

test('--only runs one check', async () => {
  const dir = await workspace();
  const specPath = await writeSpec(await spec());
  const { exitCode } = await runGate({
    gate: 'static',
    checks: [...passing, ...failing],
    argv: argv(specPath, dir, ['--only', 'ok']),
  });
  assert.equal(exitCode, 0);
});

test('--log writes what the checks logged', async () => {
  const dir = await workspace();
  const specPath = await writeSpec(await spec());
  const logPath = path.join(dir, 'gate.log');
  const logging = [{ id: 'talks', requirement: 'x', run: (ctx) => { ctx.log('ran the tool'); return []; } }];
  await runGate({ gate: 'codegen', checks: logging, argv: argv(specPath, dir, ['--log', logPath]) });
  assert.match(await readFile(logPath, 'utf8'), /ran the tool/);
});

test('the command line recorded in the JSON names the right script for ci-xml', async () => {
  const dir = await workspace();
  const specPath = await writeSpec(await spec());
  const { result } = await runGate({ gate: 'ci-xml', checks: passing, argv: argv(specPath, dir) });
  assert.match(result.command, /^node verify\/gates\/ci-repo\.mjs /);
});

test('acceptance lookup maps a check to its id and severity, and falls back to the sentence', async () => {
  const specValue = await spec();
  assert.equal(acceptanceFor(specValue, 'ci-xml', 'routeKeys').length, 1);
  assert.equal(requirementFor(specValue, 'ci-xml', 'routeKeys', 'fallback'), 'A-02-07');
  assert.equal(requirementFor(specValue, 'ci-xml', 'nothingLikeThis', 'fallback sentence'), 'fallback sentence');
  assert.equal(severityFor(specValue, 'design', 'token-bar'), 'minor');
  assert.equal(severityFor(specValue, 'ci-xml', 'routeKeys'), 'blocker');
  assert.equal(severityFor(specValue, 'ci-xml', 'nothingLikeThis'), 'blocker');
});
