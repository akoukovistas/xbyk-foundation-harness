// The boot gate (POC Invoke-BootGate): starts the site and requires every channel origin to answer, not just the
// health endpoint - a missing binding 404s a whole channel.
import { mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { getPropertyValue, psArray, psString } from '../../core/json.ts';
import { roundTripTimestamp } from '../../core/journal.ts';
import type { GateFinding, RunBuiltinGate } from '../../pipeline/contracts.ts';
import { httpRequest } from '../../workspace/http.ts';
import { startSite } from '../../workspace/site.ts';
import { finishGate, gateEnvironment, getGateRequirementId, newGateFinding, newGateResult, readGateSpec } from './common.ts';

/** How long the site gets to answer its health endpoint; the POC's default. */
export const bootGateTiming = { timeoutSeconds: 300 };

export const run: RunBuiltinGate = async (context) => {
  const { workspacePath, stageId, logPath } = context;
  const startedAt = roundTripTimestamp();
  const spec = await readGateSpec(context.specPath);
  const findings: GateFinding[] = [];
  const requirement = getGateRequirementId(spec, 'boot', 'The site boots and every channel origin answers');
  const command = 'tools/Start-Site.ps1';

  try {
    const status = await startSite(workspacePath, { env: await gateEnvironment(context), timeoutSeconds: bootGateTiming.timeoutSeconds });
    await mkdir(path.dirname(path.resolve(logPath)), { recursive: true });
    await writeFile(logPath, `health: ${status.healthUrl ?? ''} -> ${status.healthy ? 'True' : 'False'}${os.EOL}`, 'utf8');
  } catch (error) {
    findings.push(newGateFinding(requirement, 'blocker', error instanceof Error ? error.message : String(error), 'pwsh tools/Start-Site.ps1'));
    return finishGate(context, newGateResult({ gate: 'boot', stageId, startedAt, command, logPath, findings }));
  }

  for (const channel of psArray(getPropertyValue(spec, 'channels', []))) {
    const origin = psString(getPropertyValue(channel, 'origin'));
    if (!origin) continue;
    const codeName = psString(getPropertyValue(channel, 'codeName'));
    let statusCode = 0;
    let probeError: string | null = null;
    try {
      statusCode = (await httpRequest(origin, { timeoutMs: 30_000, maxRedirects: 5 })).status;
    } catch (error) {
      probeError = error instanceof Error ? error.message : String(error);
    }

    if (probeError !== null) {
      // Nothing is listening on that binding at all, so a whole channel is unreachable.
      findings.push(newGateFinding(requirement, 'blocker', `Channel ${codeName} root ${origin} did not answer: ${probeError}`, `curl ${origin}`));
    } else if (statusCode >= 500) {
      findings.push(newGateFinding(requirement, 'blocker', `Channel ${codeName} root ${origin} answered HTTP ${statusCode}.`, `curl ${origin}`));
    } else if (statusCode >= 400) {
      // A channel with no published home page legitimately 404s on its own root, which is exactly the state before
      // content exists; the smoke gate is what grades routes.
      findings.push(newGateFinding(
        requirement,
        'minor',
        `Channel ${codeName} root ${origin} answered HTTP ${statusCode} - the binding is live but no home page is published yet.`,
        `curl ${origin}`,
      ));
    }
  }
  return finishGate(context, newGateResult({ gate: 'boot', stageId, startedAt, command, logPath, findings }));
};
