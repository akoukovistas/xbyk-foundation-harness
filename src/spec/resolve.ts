// Resolve-StageSpec (POC scripts/modules/workspace.psm1): writes stage-spec.resolved.json - the stage spec plus the
// runtime values only the harness knows: channel origins from the reserved ports, and the run block.
import { existsSync, statSync } from 'node:fs';

import { isPlainObject, psArray, psString, psTruthy, readJsonFile, writeJsonFile, type WriteJsonOptions } from '../core/json.ts';

export interface ResolveStageSpecOptions extends WriteJsonOptions {
  /** runs/<runId>/stages/<stageId>/stage-spec.json */
  specPath: string;
  /** portRole -> origin, e.g. { primary: 'http://localhost:51234' }. Roles match without regard to case. */
  originByPortRole: Record<string, unknown> | Map<string, unknown>;
  /** The run block written into the resolved spec. */
  run: unknown;
  /** Where stage-spec.resolved.json is written. */
  outputPath: string;
}

/** Returns the resolved spec, as read with PowerShell's number model so that it renders and re-serialises as the POC's. */
export async function resolveStageSpec(options: ResolveStageSpecOptions): Promise<Record<string, unknown>> {
  const { specPath } = options;
  if (!existsSync(specPath) || !statSync(specPath).isFile()) {
    throw new Error(`Cannot validate argument on parameter 'SpecPath'. stage-spec.json not found.`);
  }
  const spec = await readJsonFile(specPath, { preserveNumbers: true });
  if (!psTruthy(spec)) throw new Error(`stage-spec.json is empty or unreadable: ${specPath}`);
  if (!isPlainObject(spec) || !Object.hasOwn(spec, 'channels')) throw new Error(`stage-spec.json has no channels: ${specPath}`);

  const origins = options.originByPortRole instanceof Map ? [...options.originByPortRole.entries()] : Object.entries(options.originByPortRole);
  for (const channel of psArray(spec.channels)) {
    if (!isPlainObject(channel)) continue;
    const portRole = psString(channel.portRole);
    const origin = origins.find(([role]) => role.toUpperCase() === portRole.toUpperCase());
    if (!origin) {
      throw new Error(`Channel '${psString(channel.codeName)}' wants portRole '${portRole}' but the workspace reserved no such port.`);
    }
    channel.origin = psString(origin[1]);
  }
  spec.run = options.run;

  await writeJsonFile(options.outputPath, spec, options);
  return spec;
}
