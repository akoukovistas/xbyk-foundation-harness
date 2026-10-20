// The e2e gate (POC Invoke-E2eGate): the Playwright end-to-end suite against the running site.
import type { RunBuiltinGate } from '../../pipeline/contracts.ts';
import { runNpmScriptGate } from './npm-script.ts';

export const run: RunBuiltinGate = (context) =>
  runNpmScriptGate(context, {
    gate: 'e2e',
    scriptName: 'test:e2e',
    fallback: 'The end-to-end suite passes',
    timeoutMinutes: 45,
    scriptArguments: ['--project=*pages', '--retries=1'],
  });
