// The ci-store gate (POC Invoke-CiStoreGate): round-trips the content - serialize with the app stopped, then require
// a clean CI repository. A dirty one means the next stage starts from content the commit does not hold.
//
// It serializes in the Development environment, as the checkpoint does: step 01 keeps CMSHashStringSalt in
// appsettings.Development.json, and the POC's gate ran without it (Kentico/xbyk-foundation-poc#10 item 4).
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';

import { psString } from '../../core/json.ts';
import { roundTripTimestamp } from '../../core/journal.ts';
import { runNative } from '../../core/proc.ts';
import { getTailText } from '../../core/text.ts';
import type { GateFinding, RunBuiltinGate } from '../../pipeline/contracts.ts';
import { stopSite } from '../../workspace/site.ts';
import { finishGate, getGateRequirementId, newGateFinding, newGateResult, readGateSpec, readGateWorkspaceInfo } from './common.ts';

export const run: RunBuiltinGate = async (context) => {
  const { workspacePath, stageId, logPath } = context;
  const startedAt = roundTripTimestamp();
  const spec = await readGateSpec(context.specPath);
  const findings: GateFinding[] = [];
  const requirement = getGateRequirementId(spec, 'ci-store', 'Content changes are serialized to the CI repository and committed');

  const projectPath = psString((await readGateWorkspaceInfo(workspacePath)).projectPath);
  if (!projectPath) {
    findings.push(newGateFinding(requirement, 'blocker', 'workspace-info.json records no projectPath, so the CI store cannot run.', 'dotnet run --no-build --no-launch-profile -- --kxp-ci-store'));
    return finishGate(context, newGateResult({ gate: 'ci-store', stageId, startedAt, command: '(not run)', logPath, findings }));
  }

  await stopSite(workspacePath);
  const projectFullPath = path.join(workspacePath, projectPath);
  const store = await runNative('dotnet', ['run', '--no-build', '--no-launch-profile', '--kxp-ci-store'], {
    cwd: projectFullPath,
    logFile: logPath,
    env: { ASPNETCORE_ENVIRONMENT: 'Development' },
    timeoutMs: 30 * 60_000,
  });
  if (store.exitCode !== 0) {
    findings.push(newGateFinding(requirement, 'blocker', await getTailText(logPath, 30), `dotnet run --no-build --no-launch-profile --kxp-ci-store (cwd ${projectPath})`));
    return finishGate(context, newGateResult({ gate: 'ci-store', stageId, startedAt, command: store.command, logPath, findings }));
  }

  const ciRepositoryPath = path.join(projectFullPath, 'App_Data', 'CIRepository');
  if (!existsSync(ciRepositoryPath) || !statSync(ciRepositoryPath).isDirectory()) {
    findings.push(newGateFinding(requirement, 'blocker', `No CI repository at ${ciRepositoryPath} after --kxp-ci-store.`, 'dotnet run --no-build --no-launch-profile --kxp-ci-store'));
    return finishGate(context, newGateResult({ gate: 'ci-store', stageId, startedAt, command: store.command, logPath, findings }));
  }

  const relativeCiPath = `${projectPath.replace(/\\/g, '/')}/App_Data/CIRepository`;
  const status = await runNative('git', ['status', '--porcelain', '--', relativeCiPath], {
    cwd: workspacePath,
    logFile: `${logPath}.gitstatus.log`,
    timeoutMs: 5 * 60_000,
  });
  let lines = status.stdout.split(/\r?\n/).filter((line) => line.trim());
  // A form's submission counter moves whenever a gate or judge submits it (kentico 07: seven forms, FormItems 0 -> 1,
  // and both fixes spent on "clean form counters"). It is runtime data, so the committed value is kept.
  const volatile: string[] = [];
  for (const line of lines.filter((l) => l.startsWith(' M'))) {
    const file = line.slice(3).trim();
    const diff = await runNative('git', ['diff', '-U0', '--', file], { cwd: workspacePath, logFile: `${logPath}.gitdiff.log`, timeoutMs: 60_000 });
    if (onlyVolatileChanges(diff.stdout)) volatile.push(file);
  }
  if (volatile.length > 0) {
    await runNative('git', ['checkout', '--', ...volatile], { cwd: workspacePath, logFile: `${logPath}.gitdiff.log`, timeoutMs: 60_000 });
    lines = lines.filter((line) => !volatile.includes(line.slice(3).trim()));
  }
  if (lines.length > 0) {
    const changed = lines.slice(0, 20);
    findings.push(newGateFinding(
      requirement,
      'blocker',
      `The CI repository changed when re-serialized, so the committed content is not what the database holds:\n${changed.join('\n')}`,
      `dotnet run --no-build --no-launch-profile --kxp-ci-store; git status --porcelain -- ${relativeCiPath}`,
    ));
  }
  return finishGate(context, newGateResult({ gate: 'ci-store', stageId, startedAt, command: store.command, logPath, findings }));
};

// Serialized fields that count runtime activity rather than describe content.
const VOLATILE_LINE = /^\s*<FormItems>\d+<\/FormItems>\s*$/;

/** True when a `git diff -U0` changes only volatile counter lines, so the file still holds the committed content. */
export function onlyVolatileChanges(diff: string): boolean {
  const changes = diff.split(/\r?\n/).filter((line) => /^[+-]/.test(line) && !/^(\+\+\+|---) /.test(line));
  return changes.length > 0 && changes.every((line) => VOLATILE_LINE.test(line.slice(1)));
}
