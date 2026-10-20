// What every builtin gate shares: the finding and result shapes, the evidence file, and the small lookups the POC's
// gates.psm1 provided (New-GateFinding, New-GateResult, Save-GateResult, Get-GateRequirementId,
// Get-WorkspaceSolutionPath, Test-NpmScript, Get-TestFailureText).
//
// Like the POC's Invoke-<Gate>Gate functions, a builtin gate ignores context.minor: the dispatcher (POC
// Invoke-StageGate.ps1, here src/pipeline/gates.ts) downgrades a minor gate's findings and rewrites the file, so doing
// it here as well would prefix the evidence twice.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { isPlainObject, psArray, psEquals, psString, readJsonFile, writeJsonFile } from '../../core/json.ts';
import { roundTripTimestamp } from '../../core/journal.ts';
import { getTailText, getTruncatedText, splitLines } from '../../core/text.ts';
import type { GateContext, GateFinding, GateResult } from '../../pipeline/contracts.ts';
import { readWorkspaceSecret } from '../../workspace/secrets.ts';

/** New-GateFinding: evidence is cut at 4000 characters. */
export function newGateFinding(requirement: string, severity: 'blocker' | 'minor', evidence: string, reproduce: string | null = ''): GateFinding {
  return { requirement, severity, evidence: getTruncatedText(evidence, 4000) as string, reproduce };
}

export interface NewGateResultInput {
  gate: string;
  stageId: string;
  /** .NET round-trip time, from roundTripTimestamp(). */
  startedAt: string;
  command: string;
  logPath: string;
  findings: GateFinding[];
}

/** New-GateResult: passed is false exactly when a finding is a blocker. */
export function newGateResult(input: NewGateResultInput): GateResult {
  return {
    gate: input.gate,
    stageId: input.stageId,
    startedAt: input.startedAt,
    finishedAt: roundTripTimestamp(),
    passed: !input.findings.some((finding) => finding.severity === 'blocker'),
    minor: false,
    command: input.command,
    logPath: input.logPath,
    findings: input.findings,
  };
}

/** Save-GateResult: writes gate-<id>.json (Write-JsonFile: parent created, platform line ends) and returns the result. */
export async function finishGate(context: GateContext, result: GateResult): Promise<GateResult> {
  await writeJsonFile(context.outPath, result);
  return result;
}

/** The resolved stage spec, or null when the file is missing or unreadable (the POC passed $null on). */
export async function readGateSpec(specPath: string): Promise<Record<string, unknown> | null> {
  try {
    const spec = await readJsonFile(specPath, { preserveNumbers: true });
    return isPlainObject(spec) ? spec : null;
  } catch {
    return null;
  }
}

/** Get-GateRequirementId: the id of the spec's first acceptance item for this gate, else the fallback sentence. */
export function getGateRequirementId(spec: unknown, gate: string, fallback: string): string {
  const acceptance = isPlainObject(spec) ? psArray(spec.acceptance) : [];
  const match = acceptance.find((item) => isPlainObject(item) && psEquals(item.gate, gate));
  return match && isPlainObject(match) ? psString(match.id) : fallback;
}

/** workspace-info.json as an object ({} when absent). */
export async function readGateWorkspaceInfo(workspacePath: string): Promise<Record<string, unknown>> {
  const info = await readJsonFile(path.join(workspacePath, 'workspace-info.json'));
  return isPlainObject(info) ? info : {};
}

/** Get-WorkspaceSolutionPath: the recorded solution, or the first .slnx in the workspace. */
export async function getWorkspaceSolutionPath(workspacePath: string): Promise<string> {
  const recorded = psString((await readGateWorkspaceInfo(workspacePath)).solutionPath);
  if (recorded) return recorded;
  const solution = readdirSync(workspacePath, { withFileTypes: true }).find((entry) => entry.isFile() && /\.slnx$/i.test(entry.name));
  if (solution) return solution.name;
  throw new Error(`No solution file found in ${workspacePath}.`);
}

/** Test-NpmScript: whether the workspace's package.json declares the script. */
export async function testNpmScript(workspacePath: string, scriptName: string): Promise<boolean> {
  try {
    const pkg = await readJsonFile(path.join(workspacePath, 'package.json'));
    return isPlainObject(pkg) && isPlainObject(pkg.scripts) && pkg.scripts[scriptName] !== undefined && pkg.scripts[scriptName] !== null;
  } catch {
    return false;
  }
}

/**
 * The environment a gate's children get: what the pipeline passed, else MANAGEMENT_API_SECRET from the workspace's
 * secrets (the POC pipeline passed exactly that one variable to every gate).
 */
export async function gateEnvironment(context: GateContext): Promise<Record<string, string>> {
  if (context.env) return context.env;
  try {
    const secret = await readWorkspaceSecret(context.workspacePath);
    return { MANAGEMENT_API_SECRET: psString(secret.ManagementApiSecret) };
  } catch {
    return {};
  }
}

/**
 * Get-TestFailureText: the failed tests (✘ lines), the first failure's details and the summary from a Playwright
 * log, else the log's last lines. councilsite 02: the tail of a 500-test log was all passing lines.
 */
export async function getTestFailureText(file: string, lineCount = 40): Promise<string> {
  let lines: string[];
  try {
    lines = splitLines(readFileSync(file, 'utf8').replace(/^﻿/, ''));
  } catch {
    lines = [];
  }
  const failed = lines.filter((line) => /^\s*✘/.test(line));
  const detailStart = lines.findIndex((line) => /^\s+1\) \[/.test(line));
  if (failed.length === 0 && detailStart < 0) return getTailText(file, lineCount);
  const details = detailStart >= 0 ? lines.slice(detailStart, Math.min(lines.length - 1, detailStart + lineCount - 1) + 1) : [];
  const summary = lines.filter((line) => /^\s+\d+ (failed|flaky|passed|skipped)/.test(line));
  return [...failed.slice(0, 15), '', ...details, '', ...summary].join('\n');
}
