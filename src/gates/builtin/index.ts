// The builtin gates by id, for the pipeline's dispatcher (POC Get-PowerShellGate, cheapest first).
import type { RunBuiltinGate } from '../../pipeline/contracts.ts';
import { run as a11y } from './a11y.ts';
import { run as boot } from './boot.ts';
import { run as build } from './build.ts';
import { run as ciStore } from './ci-store.ts';
import { run as e2e } from './e2e.ts';
import { undoingFormSubmissions } from './form-mark.ts';
import { run as forms } from './forms.ts';
import { run as mcp } from './mcp.ts';
import { run as migration } from './migration.ts';
import { run as unit } from './unit.ts';

export const BUILTIN_GATES: Readonly<Record<string, RunBuiltinGate>> = Object.freeze({
  mcp,
  build,
  unit,
  boot,
  'ci-store': ciStore,
  forms: undoingFormSubmissions(forms),
  e2e: undoingFormSubmissions(e2e),
  a11y,
  migration,
});
