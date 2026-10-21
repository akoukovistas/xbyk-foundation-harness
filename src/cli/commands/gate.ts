// kfb gate: runs one or more of the active stage's gates in a workspace, exactly as the pipeline runs them. This is
// what the workspace's scripts/verify.ps1 calls, so a builder can check its own work against the harness's gates
// (the POC's verify.ps1 called scripts/Invoke-StageGate.ps1 under the harness root for the same purpose).
//
// The stage comes from <workspace>/.harness/current-stage.json, which the pipeline writes when a stage starts (stage.ts):
// stage id, resolved spec, gate list, minor gates, evidence folder, and the pack set (packsDir + profile) and gate script
// root the run resolved its gates from. Each gate goes through the pipeline's dispatcher (runGate) with the same
// environment (MANAGEMENT_API_SECRET from the workspace secrets), the same minor downgrade, and writes
// <evidence>/gates/gate-<id>.json where the pipeline writes it. A gate whose `needs` failed or was skipped earlier in
// the same call is recorded as skipped (D-14). Nothing is journaled: a self-check is not a pass of the run.
//
// Output contract (agents parse it; keep it stable, see GATE_USAGE):
//   exit 0 every gate passed, 1 a gate has a blocker or was skipped, 2 harness error (nothing usable ran).
//   --json prints exactly one JSON object on stdout (GateCommandSummary); everything else goes to stderr.
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { getPropertyValue, psArray, psString, readJsonFile } from '../../core/json.ts';
import { loadPackSet, PACKS_DIR } from '../../packs/loader.ts';
import type { GateContext, GateResult } from '../../pipeline/contracts.ts';
import { loadWorkspaceSide } from '../../pipeline/context.ts';
import { gateBlockerCount, gateFindings, gatePassed } from '../../pipeline/gate-result.ts';
import { gateRunEnvironment, gateSkipped, newSkippedGateResult, runGate, saveGateResult, unmetNeeds } from '../../pipeline/gates.ts';
import { readWorkspaceSecret } from '../../workspace/secrets.ts';

export const GATE_USAGE = `Usage:
  kfb gate --workspace <dir> [--gate <id>[,<id>...]] [--json]

Runs gates of the stage active in the workspace (.harness/current-stage.json) the way the build runs them, and writes
each result to the stage's evidence folder (gates/gate-<id>.json).

  --workspace <dir>   The workspace; default the current directory
  --gate <id,...>     Gates to run, in this order (repeatable or comma-separated); default every gate of the stage.
                      A gate the stage does not list is an error. A gate whose needed gate failed in this call is skipped.
  --json              Print one JSON summary object on stdout (all other output goes to stderr):
                        { "schemaVersion": 1, "workspace", "stageId", "passed", "exitCode", "error",
                          "gates": [ { "gate", "passed", "minor", "skipped", "skippedBecause", "blockerCount",
                                       "minorCount", "resultPath", "findings": [ { "requirement", "severity",
                                       "evidence", "reproduce" } ] } ] }
                      "error" is null unless exitCode is 2.

Exit codes: 0 every gate passed, 1 a gate has a blocker or was skipped, 2 harness error.`;

export interface GateCommandFinding {
  requirement: string;
  severity: string;
  evidence: string;
  reproduce: string | null;
}

export interface GateCommandGate {
  gate: string;
  passed: boolean;
  minor: boolean;
  skipped: boolean;
  skippedBecause: string[];
  blockerCount: number;
  minorCount: number;
  resultPath: string;
  findings: GateCommandFinding[];
}

/** What `kfb gate --json` prints. schemaVersion changes only when a field changes meaning or goes away. */
export interface GateCommandSummary {
  schemaVersion: 1;
  workspace: string;
  stageId: string | null;
  passed: boolean;
  exitCode: 0 | 1 | 2;
  error: string | null;
  gates: GateCommandGate[];
}

/** .harness/current-stage.json as the pipeline writes it (stage.ts). */
export interface CurrentStage {
  stageId: string;
  specPath: string;
  gates: string[];
  minorGates: string[];
  evidencePath: string;
  harnessRoot: string;
  packsDir: string;
  profile?: string;
  gateScriptRoot: string;
}

export interface GateCommandOptions {
  workspacePath: string;
  gateIds?: string[];
  /** Replaces the built-in gate runner (tests). */
  runBuiltinGate?: (builtin: string, context: GateContext) => Promise<GateResult>;
  warn?: (message: string) => void;
}

class GateCommandError extends Error {}

function isFile(file: string): boolean {
  return existsSync(file) && statSync(file).isFile();
}

/** Reads and checks .harness/current-stage.json. Older records (before kfb gate) fall back to the harness root's packs. */
export async function readCurrentStage(workspacePath: string): Promise<CurrentStage> {
  const file = path.join(workspacePath, '.harness', 'current-stage.json');
  if (!isFile(file)) throw new GateCommandError(`No stage is active in this workspace (${file} is missing), so there is nothing to verify.`);
  const raw = await readJsonFile(file).catch((error: Error) => {
    throw new GateCommandError(`${file} cannot be read: ${error.message}`);
  });
  const text = (name: string) => psString(getPropertyValue(raw, name, ''));
  const list = (name: string) => psArray(getPropertyValue(raw, name, [])).map(psString).filter(Boolean);
  const stageId = text('stageId');
  const specPath = text('specPath');
  const evidencePath = text('evidencePath');
  if (!stageId || !specPath || !evidencePath) throw new GateCommandError(`${file} has no stageId, specPath or evidencePath.`);
  const harnessRoot = text('harnessRoot');
  const profile = text('profile');
  return {
    stageId,
    specPath,
    gates: list('gates'),
    minorGates: list('minorGates'),
    evidencePath,
    harnessRoot,
    packsDir: text('packsDir') || (harnessRoot ? path.join(harnessRoot, 'packs') : PACKS_DIR),
    ...(profile ? { profile } : {}),
    gateScriptRoot: text('gateScriptRoot') || harnessRoot || path.dirname(PACKS_DIR),
  };
}

function summarizeGate(result: GateResult, resultPath: string): GateCommandGate {
  const findings = gateFindings(result).map((finding) => ({
    requirement: psString(getPropertyValue(finding, 'requirement')),
    severity: psString(getPropertyValue(finding, 'severity')),
    evidence: psString(getPropertyValue(finding, 'evidence')),
    reproduce: (getPropertyValue(finding, 'reproduce') as string | null | undefined) ?? null,
  }));
  const skipped = gateSkipped(result);
  return {
    gate: result.gate,
    passed: gatePassed(result),
    minor: result.minor === true,
    skipped,
    skippedBecause: skipped ? psArray(getPropertyValue(result, 'skippedBecause', [])).map(psString) : [],
    blockerCount: gateBlockerCount(result),
    minorCount: findings.filter((f) => f.severity === 'minor').length,
    resultPath,
    findings,
  };
}

/** Runs the gates; never throws (a harness error is exitCode 2 with `error`). */
export async function runGateCommand(options: GateCommandOptions): Promise<GateCommandSummary> {
  const workspace = path.resolve(options.workspacePath);
  const summary: GateCommandSummary = { schemaVersion: 1, workspace, stageId: null, passed: false, exitCode: 2, error: null, gates: [] };
  try {
    const stage = await readCurrentStage(workspace);
    summary.stageId = stage.stageId;
    const gateIds = options.gateIds && options.gateIds.length > 0 ? options.gateIds : stage.gates;
    if (gateIds.length === 0) throw new GateCommandError(`Stage ${stage.stageId} lists no gates.`);
    const unknown = gateIds.filter((id) => !stage.gates.includes(id));
    if (unknown.length > 0) {
      throw new GateCommandError(`Not a gate of this stage: ${unknown.join(', ')}. The stage's gates are: ${stage.gates.join(', ')}.`);
    }

    const packSet = await loadPackSet({ packsDir: stage.packsDir, profile: stage.profile });
    const missing = gateIds.filter((id) => !packSet.gates[id]);
    if (missing.length > 0) throw new GateCommandError(`Gate(s) ${missing.join(', ')} are not declared by any pack in ${stage.packsDir}${stage.profile ? ` (profile ${stage.profile})` : ''}.`);
    const runBuiltinGate = options.runBuiltinGate ?? (await loadWorkspaceSide()).runBuiltinGate;
    // The same secret the run reads (run.ts); an unreadable secrets file gives the gates an empty one, as in the run.
    const secret = await readWorkspaceSecret(workspace).catch(() => ({} as Record<string, unknown>));
    const env = gateRunEnvironment(psString(getPropertyValue(secret, 'ManagementApiSecret')));
    const gateDirectory = path.join(stage.evidencePath, 'gates');
    const minor = new Set(stage.minorGates);

    const verdicts = new Map<string, GateResult>();
    for (const gateId of gateIds) {
      const definition = packSet.gates[gateId];
      const outPath = path.join(gateDirectory, `gate-${gateId}.json`);
      const because = unmetNeeds(definition, verdicts);
      const result = because.length > 0
        ? await saveGateResult(newSkippedGateResult(gateId, stage.stageId, because, minor.has(gateId), path.join(gateDirectory, `${gateId}.log`)), outPath)
        : await runGate({
          gateId,
          stageId: stage.stageId,
          specPath: stage.specPath,
          workspacePath: workspace,
          outPath,
          minor: minor.has(gateId),
          definition,
          env,
          scriptRoot: stage.gateScriptRoot,
          runBuiltinGate,
          warn: options.warn,
        });
      verdicts.set(gateId, result);
      summary.gates.push(summarizeGate(result, outPath));
    }
    summary.passed = summary.gates.every((g) => g.passed);
    summary.exitCode = summary.passed ? 0 : 1;
  } catch (error) {
    summary.error = error instanceof Error ? error.message : String(error);
    summary.passed = false;
    summary.exitCode = 2;
  }
  return summary;
}

function printSummary(summary: GateCommandSummary): void {
  for (const gate of summary.gates) {
    console.log(`--- gate ${gate.gate}`);
    if (gate.skipped) {
      console.log(`    SKIPPED: needs ${gate.skippedBecause.join(', ')}, which did not pass`);
      continue;
    }
    if (gate.blockerCount === 0) {
      console.log(`    passed${gate.minorCount > 0 ? ` (${gate.minorCount} minor finding(s))` : ''}`);
      continue;
    }
    for (const finding of gate.findings.filter((f) => f.severity === 'blocker')) {
      console.log(`    BLOCKER ${finding.requirement}`);
      console.log(`      ${finding.evidence}`);
      if (finding.reproduce) console.log(`      reproduce: ${finding.reproduce}`);
    }
  }
  if (summary.exitCode === 2) console.error(`kfb gate: ${summary.error}`);
  else if (summary.passed) console.log(`kfb gate: all ${summary.gates.length} gate(s) passed.`);
  else console.log(`kfb gate: ${summary.gates.filter((g) => !g.passed).map((g) => g.gate).join(', ')} did not pass.`);
}

/** kfb gate: 0 every gate passed, 1 a blocker or a skipped gate, 2 harness error. */
export async function gateCommand(args: string[]): Promise<number> {
  let values;
  try {
    ({ values } = parseArgs({
      args,
      options: { workspace: { type: 'string' }, gate: { type: 'string', multiple: true }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } },
      strict: true,
      allowPositionals: false,
    }));
  } catch (error) {
    console.error(`kfb gate: ${(error as Error).message}\n\n${GATE_USAGE}`);
    return 2;
  }
  if (values.help) {
    console.log(GATE_USAGE);
    return 0;
  }
  const gateIds = (values.gate ?? []).flatMap((v) => v.split(',')).map((v) => v.trim()).filter(Boolean);
  const json = values.json ?? false;
  // With --json stdout carries only the summary: anything a gate or the site helpers print goes to stderr.
  const log = console.log;
  if (json) console.log = (...items: unknown[]) => console.error(...items);
  let summary: GateCommandSummary;
  try {
    summary = await runGateCommand({
      workspacePath: values.workspace ?? process.cwd(),
      gateIds,
      warn: (message) => console.error(`WARNING: ${message}`),
    });
  } finally {
    console.log = log;
  }
  if (json) process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  else printSummary(summary);
  return summary.exitCode;
}
