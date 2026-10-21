// A decomposed, ready brief built from fixtures/demo-3page (via test/brief/helpers.ts makeDemoRun and kfb prepare
// --mode decompose), and the sample answers that describe it.
import path from 'node:path';

import { confirmScope } from '../../src/brief/confirm.ts';
import { prepareBrief } from '../../src/brief/prepare-poc-run.ts';
import { runReadiness } from '../../src/brief/readiness/ready.ts';
import { REPO_ROOT } from '../../src/packs/loader.ts';
import { makeDemoRun, MINIMAL_MODEL, tempDir, type RunOptions } from '../brief/helpers.ts';

export const DEMO_SAMPLES = path.join(REPO_ROOT, 'test', 'compile', 'samples', 'demo-3page');
export const POC_DEMO_GOLDEN = path.join(REPO_ROOT, 'test', 'compile', 'golden', 'poc-demo-3page');

export interface DemoBriefOptions extends RunOptions {
  /** Leave design/conventions.md out, so P3 runs. */
  noConventions?: boolean;
}

/** A decomposed demo brief whose readiness verdict is current and ready (placeholder copy accepted). */
export async function makeDemoBrief(t: Parameters<typeof tempDir>[0], options: DemoBriefOptions = {}): Promise<string> {
  const root = await tempDir(t);
  const { noConventions, ...runOptions } = options;
  const run = await makeDemoRun(root, { tokens: true, model: MINIMAL_MODEL, agentResources: !noConventions, padAcceptance: true, ...runOptions });
  const brief = path.join(root, 'brief');
  await prepareBrief(brief, { source: `poc-run:${run}`, mode: 'decompose' });
  await confirmScope(brief, { placeholders: 'accept' });
  const { report } = await runReadiness(brief);
  if (report.verdict === 'not-ready') throw new Error(`the demo brief is not ready: ${JSON.stringify(report.findings.filter((f) => f.severity === 'blocker'))}`);
  return brief;
}
