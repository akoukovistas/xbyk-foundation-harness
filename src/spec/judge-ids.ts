// Get-JudgeGradedAcceptanceId (POC scripts/modules/workspace.psm1): the acceptance ids a judge of the given kind must
// return exactly once.
import { getPropertyValue, psArray, psIn, psString } from '../core/json.ts';

export type JudgeKind = 'static' | 'runtime' | 'any';

export function getJudgeGradedAcceptanceId(spec: unknown, kind: JudgeKind | string = 'any'): string[] {
  const normalised = kind.toLowerCase();
  if (!['static', 'runtime', 'any'].includes(normalised)) {
    throw new Error(`Cannot validate argument on parameter 'Kind'. The argument "${kind}" does not belong to the set "static,runtime,any".`);
  }
  const gates = normalised === 'static' ? ['judge'] : normalised === 'runtime' ? ['runtime-judge'] : ['judge', 'runtime-judge'];
  return psArray(getPropertyValue(spec, 'acceptance', []))
    .filter((item) => psIn(getPropertyValue(item, 'gate'), gates))
    .map((item) => psString(getPropertyValue(item, 'id')));
}
