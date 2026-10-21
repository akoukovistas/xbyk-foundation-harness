// Runs one parity scenario with the Node harness (kfb build, Claude stub, real step 01), normalises the run and compares
// it with the POC golden.
//
//   node tools/parity/record-node.ts <scenario> [--out <file>] [--keep-workspace]
//
// Needs the same machine setup as record-poc.ts (LocalDB, a licence in XBYK_LICENSE_FILE). Exit 0 when the record
// equals parity/goldens/<scenario>.json, 1 when it differs, 2 when the run could not be recorded.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { resolveRunsRoot } from '../../src/core/runs-root.ts';
import { removeWorkspace } from '../../src/workspace/remove.ts';
import { REPO_ROOT } from '../provenance.ts';
import { diffValues } from './compare.ts';
import { applyKnownDifferences, parallelGateIds } from './known-differences.ts';
import { normaliseRun, serialiseRecord } from './normalise.ts';
import { loadScenarios } from './scenarios.ts';

// Differences the port makes on purpose and the goldens cannot share (see parity/KNOWN-POC-DIFFERENCES.md).
//
// Tolerated by path (anything at these paths may differ):
// - stage-start names the POC manifest file, the Node harness names the pack or profile it loaded.
//
// Applied to the records before they are compared (tools/parity/known-differences.ts, shared with the T1 test), so the
// rest of each affected file is still compared line for line:
// - D-02, prompt-02.4-*.md: the page-list lines are dropped on both sides. The Node prompts list each page once with its
//   path, design and source; the POC listed seven .NET property names per page. A path tolerance on the whole file
//   would also hide a regression in the rest of the prompt, so this is narrower than a TOLERATED entry.
// - D-14, gate passes: the Node record is projected onto the POC's stop-at-the-first-failed-gate view (the gate events
//   after a pass's first failure, the results of gates the POC would not have run, and their blocks in the fix brief,
//   whose verify command and the fix event's blocker count are recomputed). The projection keeps the POC's own gates.
const TOLERATED = [/^\$\.journal\[\d+\]\.manifest /];

function newestRunDir(runsRoot: string, since: number): string {
  const candidates = readdirSync(runsRoot)
    .map((name) => path.join(runsRoot, name))
    .filter((dir) => statSync(dir).isDirectory() && statSync(dir).birthtimeMs >= since - 1000)
    .sort((a, b) => statSync(b).birthtimeMs - statSync(a).birthtimeMs);
  if (candidates.length === 0) throw new Error(`no run directory appeared under ${runsRoot}`);
  return candidates[0];
}

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { out: { type: 'string' }, 'keep-workspace': { type: 'boolean', default: false } },
  });
  const scenario = (await loadScenarios()).find((s) => s.id === positionals[0]);
  if (!scenario?.kfbArgs) {
    console.error('usage: node tools/parity/record-node.ts <scenario with kfbArgs in parity/scenarios.json>');
    return 2;
  }
  const started = Date.now();
  const args = [path.join(REPO_ROOT, 'bin', 'kfb.mjs'), 'build', ...scenario.kfbArgs];
  console.log(`node ${args.join(' ')}`);
  const run = spawnSync(process.execPath, args, {
    cwd: REPO_ROOT,
    env: { ...process.env, ...scenario.env },
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  const exitCode = run.status ?? 2;
  // The same resolver kfb build used (--runs-root, KFB_RUNS_ROOT, <repo>/runs in a checkout).
  const runsRoot = resolveRunsRoot({ env: { ...process.env, ...scenario.env } }).path;
  if (!existsSync(runsRoot)) return 2;
  const runDir = newestRunDir(runsRoot, started);
  const result = JSON.parse((await readFile(path.join(runDir, 'build-result.json'), 'utf8')).replace(/^﻿/, ''));
  const workspaceDir: string | null = result.workspacePath || null;

  const record = await normaliseRun({ runDir, workspaceDir, harnessRoot: REPO_ROOT, exitCode });
  const out = values.out ?? path.join(tmpdir(), `kfb-parity-${scenario.id}.json`);
  await mkdir(path.dirname(out), { recursive: true });
  await writeFile(out, serialiseRecord(record), 'utf8');
  console.log(`wrote ${out}`);

  if (workspaceDir && !values['keep-workspace']) await removeWorkspace(workspaceDir);

  const compared = applyKnownDifferences(
    JSON.parse(await readFile(path.join(REPO_ROOT, 'parity', 'goldens', `${scenario.id}.json`), 'utf8')),
    JSON.parse(serialiseRecord(record)),
    await parallelGateIds(),
  );
  const differences = diffValues(compared.golden, compared.node).filter((d) => !TOLERATED.some((t) => t.test(d.path)));
  for (const d of differences.slice(0, 60)) {
    console.log(`${d.path}\n  poc:  ${JSON.stringify(d.expected)}\n  node: ${JSON.stringify(d.actual)}`);
  }
  console.log(differences.length === 0 ? `parity ${scenario.id}: equal` : `parity ${scenario.id}: ${differences.length} difference(s)`);
  return differences.length === 0 ? 0 : 1;
}

process.exitCode = await main();
