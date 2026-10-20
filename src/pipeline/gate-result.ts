// What the dispatcher does with a gate result: ConvertTo-MinorResult (POC scripts/Invoke-StageGate.ps1) and the reads
// the pipeline makes of a result it read back from JSON. The result shape itself and its constructors (New-GateFinding,
// New-GateResult, Save-GateResult, Get-GateRequirementId) live with the built-in gates in src/gates/builtin/common.ts.
import { getPropertyValue, psArray, psString, psTruthy } from '../core/json.ts';
import type { GateResult } from './contracts.ts';

/**
 * ConvertTo-MinorResult: every finding downgraded to minor, so a gate the stage lists as minor informs the report
 * without failing it. The result always passes.
 */
export function convertToMinorResult(result: unknown): GateResult {
  const findings = psArray(getPropertyValue(result, 'findings', [])).map((finding) => ({
    requirement: psString(getPropertyValue(finding, 'requirement')),
    severity: 'minor' as const,
    evidence: `[reported as minor: this gate is in the stage's MinorGates] ${psString(getPropertyValue(finding, 'evidence'))}`,
    reproduce: (getPropertyValue(finding, 'reproduce') as string | null) ?? null,
  }));
  return {
    gate: psString(getPropertyValue(result, 'gate')),
    stageId: psString(getPropertyValue(result, 'stageId')),
    startedAt: psString(getPropertyValue(result, 'startedAt')),
    finishedAt: psString(getPropertyValue(result, 'finishedAt')),
    passed: true,
    minor: true,
    command: psString(getPropertyValue(result, 'command')),
    logPath: psString(getPropertyValue(result, 'logPath')),
    findings,
  };
}

/** The findings of a gate result read from JSON, as an array (none when absent). */
export function gateFindings(result: unknown): unknown[] {
  return psArray(getPropertyValue(result, 'findings', []));
}

/** How many findings of a gate result are blockers. */
export function gateBlockerCount(result: unknown): number {
  return gateFindings(result).filter((f) => getPropertyValue(f, 'severity') === 'blocker').length;
}

/** Get-PropertyValue $result 'passed' -Default $false, as PowerShell reads it in a condition. */
export function gatePassed(result: unknown): boolean {
  return psTruthy(getPropertyValue(result, 'passed', false));
}
