import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';

import { runGate } from '../lib/gate.mjs';
import { checks, GATE } from '../codegen.mjs';
import { workspace, spec, writeSpec, argv, writeText } from './helpers/fixture.mjs';

/**
 * The gate shells out to `pwsh -File scripts/regen-models.ps1 -Check`. XBYK_GATE_RUNNER replaces the
 * executable with a stub, so the test exercises the real argument assembly and the real handling of an
 * exit code without needing PowerShell, a database or a code generator.
 */
async function withStub(exitCode, body) {
  const stub = path.join(await stubDir(), 'stub.mjs');
  await writeText(
    stub,
    `console.log('regen-models stub, arguments: ' + process.argv.slice(2).join(' '));
console.log('Models/Acme.Article.generated.cs differs from the database');
process.exit(${exitCode});
`,
  );
  const previous = process.env.XBYK_GATE_RUNNER;
  process.env.XBYK_GATE_RUNNER = JSON.stringify(['node', stub]);
  try {
    return await body();
  } finally {
    if (previous === undefined) delete process.env.XBYK_GATE_RUNNER;
    else process.env.XBYK_GATE_RUNNER = previous;
  }
}

let stubRoot = null;
async function stubDir() {
  if (!stubRoot) stubRoot = await workspace();
  return stubRoot;
}

async function run(workspaceDir, specValue, extra = []) {
  const specPath = await writeSpec(specValue);
  return runGate({ gate: GATE, checks, argv: argv(specPath, workspaceDir, extra) });
}

test('no regen script is a warning, not a failure — the gate says what is missing', async () => {
  const dir = await workspace();
  const { result, exitCode } = await run(dir, await spec());
  assert.equal(exitCode, 0);
  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].severity, 'minor');
  assert.match(result.findings[0].evidence, /scripts\/regen-models\.ps1 does not exist/);
});

test('a regen check that exits 0 produces no finding', async () => {
  const dir = await workspace();
  await writeText(path.join(dir, 'scripts', 'regen-models.ps1'), 'param([switch] $Check)\n');
  const specValue = await spec();
  const { result, exitCode } = await withStub(0, () => run(dir, specValue));
  assert.deepEqual(result.findings, []);
  assert.equal(exitCode, 0);
});

test('a regen check that exits non-zero is a blocker carrying the tool output', async () => {
  const dir = await workspace();
  await writeText(path.join(dir, 'scripts', 'regen-models.ps1'), 'param([switch] $Check)\n');
  const specValue = await spec();
  const { result, exitCode } = await withStub(1, () => run(dir, specValue));
  assert.equal(exitCode, 1);
  assert.equal(result.findings[0].severity, 'blocker');
  assert.match(result.findings[0].evidence, /differs from the database/);
  assert.match(result.findings[0].reproduce, /regen-models\.ps1 -Check/);
});

test('--minor downgrades the freshness blocker, as stages 03 and 06 ask', async () => {
  const dir = await workspace();
  await writeText(path.join(dir, 'scripts', 'regen-models.ps1'), 'param([switch] $Check)\n');
  const specValue = await spec();
  const { result, exitCode } = await withStub(1, () => run(dir, specValue, ['--minor']));
  assert.equal(exitCode, 0);
  assert.equal(result.findings[0].severity, 'minor');
});
