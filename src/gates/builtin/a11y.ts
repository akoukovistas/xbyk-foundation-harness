// The a11y gate (POC Invoke-A11yGate): the accessibility suite; serious and critical violations block.
import type { RunBuiltinGate } from '../../pipeline/contracts.ts';
import { runNpmScriptGate } from './npm-script.ts';

export const run: RunBuiltinGate = (context) =>
  runNpmScriptGate(context, {
    gate: 'a11y',
    scriptName: 'test:a11y',
    fallback: 'The site has no serious or critical accessibility violations',
    timeoutMinutes: 45,
    scriptArguments: ['--retries=1'],
  });
