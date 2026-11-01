// The forms section of a foundation brief: features/kentico.forms/pack.json (the forms inventory, discovery/FORMS.json
// in the POC's shape, under `data.inventory`) and features/kentico.forms/FORMS-BRIEF.md (the owner's forms decisions:
// notification recipients, autoresponders, reCAPTCHA keys, external forms to rebuild).
//
// Both are optional. Without the inventory, kfb compile detects the forms on the brief's design reference pages; an
// inventory with no forms means "no forms". Without the owner brief, every form notifies one disabled placeholder user.
import path from 'node:path';

import { BRIEF_PATHS, briefPath, isFile, type LoadedBrief } from '../brief/load.ts';
import type { FormsInventory } from './detect.ts';

export const FORMS_FEATURE_ID = 'kentico.forms';
export const FORMS_FEATURE_DIR = `${BRIEF_PATHS.features}/${FORMS_FEATURE_ID}`;
export const FORMS_BRIEF_FILE = 'FORMS-BRIEF.md';

/** The brief's forms inventory, or undefined when the brief has none (compile then detects). */
export function briefFormsInventory(brief: LoadedBrief): FormsInventory | undefined {
  const section = brief.features.find((feature) => feature.id === FORMS_FEATURE_ID)?.data;
  const inventory = (section?.data as { inventory?: unknown } | undefined)?.inventory;
  return inventory && typeof inventory === 'object' && Array.isArray((inventory as FormsInventory).forms) ? (inventory as FormsInventory) : undefined;
}

/** features/kentico.forms/FORMS-BRIEF.md of a brief, when the owner wrote one. */
export function briefFormsBriefPath(dir: string): string | undefined {
  const file = path.join(briefPath(dir, FORMS_FEATURE_DIR), FORMS_BRIEF_FILE);
  return isFile(file) ? file : undefined;
}
