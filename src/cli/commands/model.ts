// kfb model: the P2 content-model step on a brief (src/brief/model/run.ts). Output contract in MODEL_USAGE.
// Exit codes: 0 the model gate passed, 1 the gate failed or the brief refuses the step, 2 usage or harness error.
import { parseArgs } from 'node:util';

import { BriefError } from '../../brief/load.ts';
import { MODEL_USAGE, ModelFailed, ModelRefused, runModel, type ModelResult } from '../../brief/model/run.ts';
import { PocScriptError } from '../../compile/poc.ts';
import { SessionFailed } from '../../compile/session.ts';

export interface ModelCommandOutput extends Partial<ModelResult> {
  schemaVersion: 1;
  kind: 'kfb-model';
  exitCode: 0 | 1 | 2;
  error: string | null;
  brief: string;
}

function formatResult(result: ModelResult): string {
  const lines = [
    `Content model (${result.mode}${result.dryRun ? ', dry run' : ''}): gate ${result.passed ? 'passed' : 'FAILED'}; ${result.contentTypes} content type(s), ${result.passes} pass(es), converged ${result.converged}, structurally valid ${result.structurallyValid}.`,
  ];
  for (const phase of result.phases) {
    lines.push(`  ${phase.label.padEnd(16)} ${phase.status}${phase.promptKb ? ` (prompt ${phase.promptKb} KB${phase.costUsd > 0 ? `, ${phase.costUsd.toFixed(2)} USD` : ''})` : ''}`);
  }
  if (result.verifier) lines.push(`  verifier: ${result.verifier.findings} finding(s), ${result.verifier.blocking} blocker/major, needsRevision ${result.verifier.needsRevision}`);
  if (result.normalised.length > 0) lines.push(`  normalised ${result.normalised.length} codeName-only item(s) to name`);
  if (result.selectorRepair) lines.push(`  selector limits: ${result.selectorRepair.applied} applied, ${result.selectorRepair.remaining} still missing`);
  for (const finding of result.findings.slice(0, 15)) lines.push(`  FINDING ${finding.ruleId} at ${finding.path}: ${finding.message}`);
  if (result.unmappedFamilies.length > 0) lines.push(`  UNMAPPED page families: ${result.unmappedFamilies.join(', ')}`);
  lines.push(`Sessions: ${result.totalCostUsd.toFixed(2)} USD`);
  for (const warning of result.warnings) lines.push(`  warning: ${warning}`);
  const written = Object.values(result.files).filter(Boolean);
  lines.push(written.length > 0 ? `Written: ${written.join(', ')}` : `Nothing written into the brief; evidence in ${result.runDir}`);
  if (result.written) lines.push(`Next: review ${result.files.overview ?? 'content-model/model.json'}, then kfb ready --brief ${result.brief}`);
  return lines.join('\n');
}

export async function modelCommand(args: string[]): Promise<number> {
  let json = args.includes('--json');
  let brief = '';
  const emit = (output: ModelCommandOutput): number => {
    if (json) console.log(JSON.stringify(output, null, 2));
    else if (output.error) console.error(`kfb model: ${output.error}${output.exitCode === 2 && /usage|required|Unknown option|unexpected/i.test(output.error) ? `\n\n${MODEL_USAGE}` : ''}`);
    return output.exitCode;
  };
  const fail = (exitCode: 1 | 2, error: string) => emit({ schemaVersion: 1, kind: 'kfb-model', exitCode, error, brief });
  let values;
  try {
    values = parseArgs({
      args, strict: true,
      options: {
        brief: { type: 'string' }, 'verify-only': { type: 'boolean' }, replace: { type: 'boolean' }, 'dry-run': { type: 'boolean' },
        fresh: { type: 'boolean' }, 'max-verifier-pass': { type: 'string' }, 'max-content-types': { type: 'string' }, json: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
      },
    }).values;
  } catch (error) {
    return fail(2, `usage: ${(error as Error).message}`);
  }
  json = values.json ?? false;
  if (values.help) {
    console.log(MODEL_USAGE);
    return 0;
  }
  if (!values.brief) return fail(2, 'usage: --brief <dir> is required');
  brief = values.brief;
  const number = (value: string | undefined) => (value === undefined ? undefined : Number(value));
  // With --json, stdout carries exactly one object: progress goes to stderr.
  const log = (line: string) => (json ? console.error(line) : console.log(line));
  try {
    const result = await runModel(brief, {
      verifyOnly: values['verify-only'] ?? false, replace: values.replace ?? false, dryRun: values['dry-run'] ?? false, fresh: values.fresh ?? false,
      maxVerifierPass: number(values['max-verifier-pass']), maxContentTypes: number(values['max-content-types']), log,
    });
    const exitCode = result.passed ? 0 : 1;
    if (!json) console.log(formatResult(result));
    return emit({ ...result, exitCode, error: null });
  } catch (error) {
    if (error instanceof ModelRefused) return fail(1, `refused: ${error.message}`);
    if (error instanceof BriefError) return fail(2, `usage: ${error.message}`);
    if (error instanceof ModelFailed || error instanceof SessionFailed || error instanceof PocScriptError) return fail(2, `failed: ${error.message}`);
    throw error;
  }
}
