// Runs a stage's deterministic gates. Port of scripts/Invoke-StageGate.ps1 (the dispatch: a node gate is spawned with
// the gate CLI, a built-in gate is imported from src/gates/builtin) and Invoke-GateSet in
// scripts/Invoke-StagePipeline.ps1 (sequential gates cheapest first with a short-circuit and a journal event each,
// the read-only gates that share the running site concurrently).
//
// A gate whose script does not exist is recorded as passed with a minor "checker exists" finding: an unwritten
// checker must never crash a run, and must never silently look like a pass. A minor gate (the stage lists it in its
// minor gates) has every finding downgraded, whatever the gate itself did with --minor.
import { existsSync, statSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';

import { roundTripTimestamp, writeJournalEvent } from '../core/journal.ts';
import { readJsonFile, writeJsonFile } from '../core/json.ts';
import { runNative } from '../core/proc.ts';
import { getTailText } from '../core/text.ts';
import { newGateFinding, newGateResult } from '../gates/builtin/common.ts';
import type { GateDefinition } from '../packs/types.ts';
import type { GateContext, GateResult } from './contracts.ts';
import type { PipelineContext } from './context.ts';
import { convertToMinorResult, gateBlockerCount, gatePassed } from './gate-result.ts';

// Fallback only: the pack's gate definition is the authority on which script a gate id runs.
const NODE_SCRIPT_ALIAS: Record<string, string> = { 'ci-xml': 'ci-repo' };

/** Save-GateResult: writes gate-<id>.json and returns the result. */
async function saveGateResult(result: GateResult, outPath: string): Promise<GateResult> {
  await writeJsonFile(outPath, result);
  return result;
}

function isFile(file: string): boolean {
  return existsSync(file) && statSync(file).isFile();
}

/** The gates/ script for a node gate, or null when it is not written yet. */
export function resolveNodeGateScript(gateId: string, scriptRoot: string, declared?: string): string | null {
  const candidates = [declared, `gates/${gateId}.mjs`, NODE_SCRIPT_ALIAS[gateId] ? `gates/${NODE_SCRIPT_ALIAS[gateId]}.mjs` : undefined];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const file = path.isAbsolute(candidate) ? candidate : path.join(scriptRoot, ...candidate.split('/'));
    if (isFile(file)) return file;
  }
  return null;
}

export interface RunGateOptions {
  gateId: string;
  stageId: string;
  specPath: string;
  workspacePath: string;
  outPath: string;
  /** Default <out folder>/<gate>.log. */
  logPath?: string;
  minor: boolean;
  definition: GateDefinition;
  /** Variables the gate's child processes need (the management API secret). */
  env?: Record<string, string>;
  /** Where node gate scripts resolve. */
  scriptRoot: string;
  runBuiltinGate: (builtin: string, context: GateContext) => Promise<GateResult>;
  warn?: (message: string) => void;
}

/** Invoke-StageGate.ps1: runs one gate, saves gate-<id>.json and returns the result. */
export async function runGate(options: RunGateOptions): Promise<GateResult> {
  const logPath = options.logPath ?? path.join(path.dirname(options.outPath), `${options.gateId}.log`);
  await mkdir(path.dirname(options.outPath), { recursive: true });
  const startedAt = roundTripTimestamp();
  const context: GateContext = {
    gateId: options.gateId,
    stageId: options.stageId,
    specPath: options.specPath,
    workspacePath: options.workspacePath,
    outPath: options.outPath,
    logPath,
    minor: options.minor,
    definition: options.definition,
    env: options.env,
  };

  if (options.definition.runner === 'builtin') {
    let result = await options.runBuiltinGate(options.definition.builtin ?? options.gateId, context);
    if (options.minor) result = convertToMinorResult(result);
    return saveGateResult(result, options.outPath);
  }

  const scriptPath = resolveNodeGateScript(options.gateId, options.scriptRoot, options.definition.script);
  if (!scriptPath) {
    const declared = options.definition.script ?? `gates/${options.gateId}.mjs`;
    options.warn?.(`Gate '${options.gateId}' has no built-in implementation and no ${declared} yet; recording it as passed with a minor finding.`);
    const finding = newGateFinding(`gate ${options.gateId} checker exists`, 'minor', `${declared} does not exist yet, so nothing was checked for this gate.`,
      `node ${declared} --spec ${options.specPath} --workspace ${options.workspacePath} --out ${options.outPath}`);
    const result = newGateResult({ gate: options.gateId, stageId: options.stageId, startedAt, command: `node ${declared} (missing)`, logPath, findings: [finding] });
    return saveGateResult(result, options.outPath);
  }

  const args = [scriptPath, '--spec', options.specPath, '--workspace', options.workspacePath, '--out', options.outPath, '--log', logPath];
  if (options.minor) args.push('--minor');
  const run = await runNative(process.execPath, args, { cwd: options.scriptRoot, logFile: logPath, env: options.env, timeoutMs: 30 * 60_000 });

  let result = (await readJsonFile(options.outPath)) as GateResult | null;
  if (run.exitCode === 2 || !result) {
    const finding = newGateFinding(`gate ${options.gateId} executable`, 'blocker',
      `The gate script exited ${run.exitCode} without a usable result. ${await getTailText(logPath, 30)}`,
      `node ${scriptPath} --spec ${options.specPath} --workspace ${options.workspacePath} --out ${options.outPath}`);
    result = newGateResult({ gate: options.gateId, stageId: options.stageId, startedAt, command: run.command, logPath, findings: [finding] });
  }
  // --minor is honoured by the gate script itself, but a script that ignores it (or failed to run at all) must not
  // be able to fail a stage that lists it as minor.
  if (options.minor) result = convertToMinorResult(result);
  return saveGateResult(result, options.outPath);
}

export interface GateSetOptions {
  gateIds: readonly string[];
  stageId: string;
  specPath: string;
  evidencePath: string;
  /** Gate ids whose findings are advisory for this stage. */
  minorGates?: readonly string[];
  concurrent?: boolean;
}

/**
 * Invoke-GateSet. Sequential: one gate after the other, each journaled, stopping at the first that fails (a failed
 * build makes every later gate's finding a consequence rather than a cause). Concurrent (two or more read-only
 * gates): all at once, not journaled, results in gate order.
 */
export async function runGateSet(ctx: PipelineContext, options: GateSetOptions): Promise<GateResult[]> {
  const gateDirectory = path.join(options.evidencePath, 'gates');
  await mkdir(gateDirectory, { recursive: true });
  const minor = new Set(options.minorGates ?? []);
  const run = (gateId: string) => {
    const definition = ctx.packSet.gates[gateId];
    if (!definition) throw new Error(`Gate '${gateId}' is not declared by any pack; a gate the harness cannot resolve would silently look like a pass.`);
    return runGate({
      gateId,
      stageId: options.stageId,
      specPath: options.specPath,
      workspacePath: ctx.workspacePath,
      outPath: path.join(gateDirectory, `gate-${gateId}.json`),
      minor: minor.has(gateId),
      definition,
      env: { MANAGEMENT_API_SECRET: ctx.managementApiSecret },
      scriptRoot: ctx.gateScriptRoot,
      runBuiltinGate: ctx.workspaceSide.runBuiltinGate,
      warn: ctx.log.warn,
    });
  };

  if (options.concurrent && options.gateIds.length > 1) {
    return Promise.all(options.gateIds.map(run));
  }

  const results: GateResult[] = [];
  for (const gateId of options.gateIds) {
    const result = await run(gateId);
    results.push(result);
    writeJournalEvent(ctx.runDir, 'gate', {
      stageId: options.stageId,
      data: { gate: gateId, passed: gatePassed(result), blockerCount: gateBlockerCount(result) },
    });
    if (!gatePassed(result)) {
      ctx.log.warn(`Gate '${gateId}' failed for ${options.stageId}; skipping the remaining gates in this pass.`);
      break;
    }
  }
  return results;
}

/** A stage's gates split as the pipeline runs them: sequential ones in pack order, then the read-only parallel ones. */
export function splitGateOrder(order: readonly string[], gates: Record<string, GateDefinition>): { sequential: string[]; parallel: string[] } {
  return {
    sequential: order.filter((id) => !gates[id]?.parallel),
    parallel: order.filter((id) => gates[id]?.parallel === true),
  };
}
