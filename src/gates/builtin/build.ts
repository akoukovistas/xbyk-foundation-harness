// The build gate (POC Invoke-BuildGate): builds the solution with the site stopped, because a running site holds the
// build output open.
import { roundTripTimestamp } from '../../core/journal.ts';
import { runNative } from '../../core/proc.ts';
import { getTailText } from '../../core/text.ts';
import type { GateFinding, RunBuiltinGate } from '../../pipeline/contracts.ts';
import { stopSite } from '../../workspace/site.ts';
import { finishGate, getGateRequirementId, getWorkspaceSolutionPath, newGateFinding, newGateResult, readGateSpec } from './common.ts';

export const run: RunBuiltinGate = async (context) => {
  const { workspacePath, stageId, logPath } = context;
  const startedAt = roundTripTimestamp();
  const spec = await readGateSpec(context.specPath);
  await stopSite(workspacePath);
  const solution = await getWorkspaceSolutionPath(workspacePath);
  const build = await runNative('dotnet', ['build', solution], { cwd: workspacePath, logFile: logPath, timeoutMs: 30 * 60_000 });

  const findings: GateFinding[] = [];
  if (build.exitCode !== 0) {
    const errorLines = build.stdout.split(/\r?\n/).filter((line) => /: error /i.test(line)).slice(0, 20);
    const evidence = errorLines.length > 0 ? errorLines.join('\n') : await getTailText(logPath, 30);
    findings.push(newGateFinding(getGateRequirementId(spec, 'build', 'The solution builds'), 'blocker', evidence, `dotnet build ${solution}`));
  }
  return finishGate(context, newGateResult({ gate: 'build', stageId, startedAt, command: build.command, logPath, findings }));
};
