// Records a parity golden from the POC baseline clone: runs build.ps1 for one scenario with the Claude stub (no real
// Claude session, $0), normalises the run and writes parity/goldens/<scenario>.json.
//
//   node tools/parity/record-poc.ts <scenario> [--baseline C:\repos\poc-baseline] [--out <file>] [--keep-workspace]
//
// Needs Windows, pwsh, LocalDB and a licence file (XBYK_LICENSE_FILE or --license). Step 01 is real, so each scenario
// takes a few minutes. The workspace is removed afterwards unless --keep-workspace.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { REPO_ROOT } from '../provenance.ts';
import { normaliseRun, serialiseRecord } from './normalise.ts';

export interface Scenario {
  id: string;
  summary: string;
  args: string[];
  env?: Record<string, string>;
  expectExit: number;
}

export async function loadScenarios(): Promise<Scenario[]> {
  return JSON.parse(await readFile(path.join(REPO_ROOT, 'parity', 'scenarios.json'), 'utf8')) as Scenario[];
}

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
    options: {
      baseline: { type: 'string', default: 'C:\\repos\\poc-baseline' },
      license: { type: 'string', default: process.env.XBYK_LICENSE_FILE ?? '' },
      out: { type: 'string' },
      'keep-workspace': { type: 'boolean', default: false },
    },
  });
  const scenario = (await loadScenarios()).find((s) => s.id === positionals[0]);
  if (!scenario) {
    console.error(`usage: node tools/parity/record-poc.ts <${(await loadScenarios()).map((s) => s.id).join('|')}>`);
    return 2;
  }
  if (!values.license || !existsSync(values.license)) {
    console.error('a licence file is required: --license <path> or XBYK_LICENSE_FILE');
    return 2;
  }
  const baseline = path.resolve(values.baseline!);
  const started = Date.now();
  const args = ['-NoProfile', '-File', path.join(baseline, 'build.ps1'), ...scenario.args, '-LicenseFile', values.license];
  console.log(`recording ${scenario.id}: pwsh ${args.slice(2).join(' ')}`);
  const run = spawnSync('pwsh', args, {
    cwd: baseline,
    env: { ...process.env, ...scenario.env },
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  const exitCode = run.status ?? 2;
  if (exitCode !== scenario.expectExit) {
    console.error(`scenario ${scenario.id} exited ${exitCode}, expected ${scenario.expectExit}; not recording`);
    return 1;
  }
  const runDir = newestRunDir(path.join(baseline, 'runs'), started);
  const result = JSON.parse((await readFile(path.join(runDir, 'build-result.json'), 'utf8')).replace(/^\uFEFF/, ''));
  const workspaceDir: string | null = result.workspacePath || null;

  const record = await normaliseRun({ runDir, workspaceDir, harnessRoot: baseline, exitCode });
  const out = values.out ?? path.join(REPO_ROOT, 'parity', 'goldens', `${scenario.id}.json`);
  await mkdir(path.dirname(out), { recursive: true });
  await writeFile(out, serialiseRecord(record), 'utf8');
  console.log(`wrote ${out}`);

  if (workspaceDir && !values['keep-workspace']) {
    spawnSync('pwsh', ['-NoProfile', '-File', path.join(baseline, 'scripts', 'Remove-FoundationWorkspace.ps1'),
      '-WorkspacePath', workspaceDir, '-KeepArtifacts', '-Confirm:$false'], { stdio: 'inherit' });
  }
  return 0;
}

process.exitCode = await main();
