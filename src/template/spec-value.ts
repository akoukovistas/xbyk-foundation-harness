// Get-SpecValue (POC scripts/modules/workspace.psm1): resolves a dotted path inside a stage spec and renders it as
// prompt text, exactly as the POC does for a spec read from JSON with -AsHashtable.
import os from 'node:os';

import { getMember, JsonBigInteger, JsonDouble, psString, toPsJson } from '../core/json.ts';

export interface SpecValueOptions {
  /** Line ending inside rendered JSON, default the platform's (ConvertTo-Json writes Environment.NewLine). */
  eol?: string;
}

/**
 * The value at `path` ('channels.0.codeName', 'expected.pageItemsPerChannel'), or null when any segment is missing.
 * Scalars render verbatim ([string] cast: booleans as True/False); arrays and objects render as indented JSON, a
 * one-element array still as an array and an empty one as `[]`. Keys match exactly; arrays also answer Count and
 * Length, strings Length.
 */
export function getSpecValue(spec: unknown, path: string, options: SpecValueOptions = {}): string | null {
  let current = spec;
  for (const segment of path.split('.')) {
    if (current === null || current === undefined) return null;
    if (/^\d+$/.test(segment) && Array.isArray(current)) {
      const index = Number(segment);
      if (index >= current.length) return null;
      current = current[index];
      continue;
    }
    const member = getMember(current, segment);
    if (!member.found) return null;
    current = member.value;
  }
  if (current === null || current === undefined) return null;
  if (['string', 'number', 'boolean', 'bigint'].includes(typeof current) || current instanceof JsonDouble || current instanceof JsonBigInteger) {
    return psString(current);
  }
  const eol = options.eol ?? os.EOL;
  if (Array.isArray(current) && current.length === 0) return '[]';
  return toPsJson(current, { eol });
}
