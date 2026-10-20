// Invoke-NpmScriptGate (POC scripts/modules/gates.psm1): one npm script as a gate, a minor finding when the project
// declares no such script. The e2e and a11y gates are this with their script and arguments.
import { roundTripTimestamp } from '../../core/journal.ts';
import { runNative } from '../../core/proc.ts';
import type { GateContext, GateFinding, GateResult } from '../../pipeline/contracts.ts';
import { finishGate, gateEnvironment, getGateRequirementId, getTestFailureText, newGateFinding, newGateResult, readGateSpec, testNpmScript } from './common.ts';

export interface NpmScriptGateOptions {
  gate: string;
  scriptName: string;
  fallback: string;
  timeoutMinutes: number;
  /** Passed to the script after `--`. */
  scriptArguments: string[];
}

export async function runNpmScriptGate(context: GateContext, options: NpmScriptGateOptions): Promise<GateResult> {
  const { workspacePath, stageId, logPath } = context;
  const startedAt = roundTripTimestamp();
  const spec = await readGateSpec(context.specPath);
  const findings: GateFinding[] = [];
  const requirement = getGateRequirementId(spec, options.gate, options.fallback);

  if (!(await testNpmScript(workspacePath, options.scriptName))) {
    findings.push(newGateFinding(
      requirement,
      'minor',
      `package.json declares no '${options.scriptName}' script; the ${options.gate} gate had nothing to run.`,
      `npm run ${options.scriptName}`,
    ));
    return finishGate(context, newGateResult({ gate: options.gate, stageId, startedAt, command: `npm run ${options.scriptName} (skipped)`, logPath, findings }));
  }

  const scriptArguments = options.scriptArguments.length > 0 ? ['--', ...options.scriptArguments] : [];
  const npm = await runNative('npm', ['run', options.scriptName, ...scriptArguments], {
    cwd: workspacePath,
    logFile: logPath,
    env: await gateEnvironment(context),
    timeoutMs: options.timeoutMinutes * 60_000,
  });
  if (npm.exitCode !== 0) {
    const suffix = options.scriptArguments.length > 0 ? ` -- ${options.scriptArguments.join(' ')}` : '';
    findings.push(newGateFinding(requirement, 'blocker', await getTestFailureText(logPath), `npm run ${options.scriptName}${suffix}`));
  }
  return finishGate(context, newGateResult({ gate: options.gate, stageId, startedAt, command: npm.command, logPath, findings }));
}
