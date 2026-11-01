// kfb build --brief after kfb compile: the compiled stage folders of a decomposed brief drive a $0 dry-run build
// (the dryrun profile, the Claude stub, the in-memory workspace side of test/pipeline/fakes.ts) to a green stage 02.
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';

import { compileBrief } from '../../src/brief/compile.ts';
import { resolveBriefBuildOptions } from '../../src/cli/commands/build.ts';
import { silentLogger } from '../../src/pipeline/context.ts';
import { runBuild, type BuildOptions } from '../../src/pipeline/run.ts';
import { fakeGateScriptRoot, fakeWorkspaceSide, tempRoot } from '../pipeline/fakes.ts';
import { DEMO_SAMPLES, makeDemoBrief } from './helpers.ts';

test('a compiled decomposed brief builds stage 02 green in a dry run', async (t) => {
  const brief = await makeDemoBrief(t);
  await compileBrief(brief, { dryRun: true, responsesDir: DEMO_SAMPLES });

  const root = await tempRoot('kfb-cb-');
  t.after(() => rm(root, { recursive: true, force: true }));
  const fake = fakeWorkspaceSide({ root, gates: {}, allowedTools: [], mcpServers: [], stepOneEvents: [] });
  const gateResults = path.join(root, 'gates.json');
  await fake.writeGateResults(gateResults);
  const gateScriptRoot = await fakeGateScriptRoot(root, ['gates/static.mjs', 'gates/codegen.mjs', 'gates/e2e-lint.mjs', 'gates/ci-repo.mjs', 'gates/smoke.mjs', 'gates/design.mjs', 'gates/chrome.mjs']);

  const options = await resolveBriefBuildOptions({ mode: 'build', briefDir: brief, dryRun: true, profile: 'dryrun' } as BuildOptions & { briefDir: string });
  const previous = process.env.KFB_FAKE_GATE_RESULTS;
  process.env.KFB_FAKE_GATE_RESULTS = gateResults;
  t.after(() => {
    if (previous === undefined) delete process.env.KFB_FAKE_GATE_RESULTS;
    else process.env.KFB_FAKE_GATE_RESULTS = previous;
  });
  const outcome = await runBuild({
    ...options,
    runsRoot: path.join(root, 'runs'),
    workspaceRoot: root,
    licenseFile: path.join(root, 'license.txt'),
    workspaceSide: fake.side,
    gateScriptRoot,
    maxRunBudgetUsd: 1200,
    xperienceVersion: '31.10.1',
    preflight: async () => ({
      checkedAt: '', machine: 'test', node: process.version, os: 'test', dotnetSdks: [], dotnetRuntimes: [], templateVersion: null,
      xperienceVersion: '31.8.4', npm: null, git: null, claude: 'stub (--dry-run)', mcpServers: {}, sqlServer: '', localDbInstances: [],
      licenseFile: null, workspaceRoot: root, freeDiskGb: null, checks: [],
    }),
    log: silentLogger,
    sleep: async () => {},
    heartbeat: false,
  });
  assert.equal(outcome.exitCode, 0, outcome.result.failureReason ?? '');
  assert.deepEqual(outcome.result.stages.map((s) => [s.id, s.outcome]), [['02-brochure_site', 'green']]);
  assert.equal(outcome.result.projectName, 'Northwind');
});
