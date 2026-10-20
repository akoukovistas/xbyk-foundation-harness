// The unit gate (POC Invoke-UnitGate): runs the solution's unit tests, or reports that the stage ships none.
import { readdirSync, type Dirent } from 'node:fs';
import path from 'node:path';

import { roundTripTimestamp } from '../../core/journal.ts';
import { runNative } from '../../core/proc.ts';
import { getTailText } from '../../core/text.ts';
import type { GateFinding, RunBuiltinGate } from '../../pipeline/contracts.ts';
import { stopSite } from '../../workspace/site.ts';
import { finishGate, getGateRequirementId, getWorkspaceSolutionPath, newGateFinding, newGateResult, readGateSpec } from './common.ts';

/** Every *Tests.csproj under a folder; links (build_resources) are not followed, as Get-ChildItem -Recurse does not. */
export function findTestProjects(root: string): string[] {
  const found: string[] = [];
  const walk = (folder: string) => {
    let entries: Dirent[];
    try {
      entries = readdirSync(folder, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && /Tests\.csproj$/i.test(entry.name)) found.push(full);
    }
  };
  walk(root);
  return found;
}

export const run: RunBuiltinGate = async (context) => {
  const { workspacePath, stageId, logPath } = context;
  const startedAt = roundTripTimestamp();
  const spec = await readGateSpec(context.specPath);
  const findings: GateFinding[] = [];
  if (findTestProjects(workspacePath).length === 0) {
    findings.push(newGateFinding('The stage ships unit tests', 'minor', 'No *Tests.csproj found in the workspace; the unit gate had nothing to run.', 'dotnet test'));
    return finishGate(context, newGateResult({ gate: 'unit', stageId, startedAt, command: 'dotnet test (skipped)', logPath, findings }));
  }

  await stopSite(workspacePath);
  const solution = await getWorkspaceSolutionPath(workspacePath);
  const test = await runNative('dotnet', ['test', solution, '--nologo'], { cwd: workspacePath, logFile: logPath, timeoutMs: 30 * 60_000 });
  if (test.exitCode !== 0) {
    const failedLines = test.stdout.split(/\r?\n/).filter((line) => /^\s*(failed|error)/i.test(line)).slice(0, 20);
    const evidence = failedLines.length > 0 ? failedLines.join('\n') : await getTailText(logPath, 30);
    findings.push(newGateFinding(getGateRequirementId(spec, 'unit', 'Unit tests pass'), 'blocker', evidence, `dotnet test ${solution}`));
  }
  return finishGate(context, newGateResult({ gate: 'unit', stageId, startedAt, command: test.command, logPath, findings }));
};
