// New-LikenessAcceptance (POC scripts/modules/workspace.psm1): the brand-likeness item the runtime judge grades on
// every stage that has design files. associationsite.example 02: the spec gave the brand call to the static judge, which read CSS;
// nothing graded the rendered pages.
import { getPropertyValue, psArray, psString } from '../core/json.ts';

export interface AcceptanceItem {
  id: string;
  gate: string;
  severity: string;
  text: string;
}

export const LIKENESS_TEXT = 'Each archetype representative is recognisably its design page: going down the -design.png screenshot section by section, every section is on the built page in the same arrangement, with the same headings, pictures and scroll-in animation.';

export function newLikenessAcceptance(spec: unknown): AcceptanceItem | null {
  if (psArray(getPropertyValue(spec, 'designFiles', [])).length === 0) return null;
  const stageNumber = psString(getPropertyValue(spec, 'stageId', '00')).split('-')[0];
  return { id: `A-${stageNumber}-LIKENESS`, gate: 'runtime-judge', severity: 'blocker', text: LIKENESS_TEXT };
}
