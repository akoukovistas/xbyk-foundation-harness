// The parity scenarios (parity/scenarios.json): how to run each one on the POC (`args`) and on the Node harness (`kfbArgs`).
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { REPO_ROOT } from '../provenance.ts';

export interface Scenario {
  id: string;
  summary: string;
  args: string[];
  kfbArgs?: string[];
  env?: Record<string, string>;
  expectExit: number;
}

export async function loadScenarios(): Promise<Scenario[]> {
  return JSON.parse(await readFile(path.join(REPO_ROOT, 'parity', 'scenarios.json'), 'utf8')) as Scenario[];
}
