// What a fix pass and a revision hand the builder. Port of Get-BlockerFinding, Get-FixPrompt, Copy-GateLogToWorkspace
// and Get-RevisionPrompt (POC scripts/Invoke-StagePipeline.ps1): the requirement, where it was reported and the evidence
// it is not met, never a suggestion - the fix is the builder's to find.
import { copyFile, mkdir } from 'node:fs/promises';
import path from 'node:path';

import { isFile } from '../claude/result.ts';
import { getJournalEvents } from '../core/journal.ts';
import { getPropertyValue, isPlainObject, psArray, psString, psTruthy } from '../core/json.ts';
import { dotnetTrim } from '../core/text.ts';

export interface BlockerFinding {
  requirement: unknown;
  evidence: unknown;
  reproduce: unknown;
  /** `gate <id> (log: <path>)` or `<kind> judge`. */
  source: string;
}

/** Every blocker of a set of gate results and judge verdicts, tagged with where it came from. */
export function getBlockerFindings(gateResults: readonly unknown[] = [], judgeResults: readonly unknown[] = []): BlockerFinding[] {
  const blockers: BlockerFinding[] = [];
  for (const result of gateResults) {
    for (const finding of psArray(getPropertyValue(result, 'findings', []))) {
      if (getPropertyValue(finding, 'severity') !== 'blocker') continue;
      blockers.push({
        requirement: getPropertyValue(finding, 'requirement'),
        evidence: getPropertyValue(finding, 'evidence'),
        reproduce: getPropertyValue(finding, 'reproduce'),
        source: `gate ${psString(getPropertyValue(result, 'gate'))} (log: ${psString(getPropertyValue(result, 'logPath'))})`,
      });
    }
  }
  for (const result of judgeResults) {
    for (const finding of psArray(getPropertyValue(result, 'findings', []))) {
      if (getPropertyValue(finding, 'severity') !== 'blocker') continue;
      blockers.push({
        requirement: getPropertyValue(finding, 'requirement'),
        evidence: getPropertyValue(finding, 'evidence'),
        reproduce: null,
        source: `${psString(getPropertyValue(result, 'kind'))} judge`,
      });
    }
  }
  return blockers;
}

/** A gate the pass skipped because a gate it needs did not pass (D-14). */
export interface SkippedGate {
  gate: string;
  because: readonly string[];
}

const GATE_SOURCE = /^gate (\S+)/i;
const verifyCommand = (gates: string) => `pwsh -File scripts/verify.ps1 -Gate ${gates} > claude-local-artifacts/verify.log 2>&1; cat claude-local-artifacts/verify.log`;
const BEST_PRACTICE =
  'Follow Kentico best practice as `CLAUDE.md` sets it out: load the KentiCopilot skill that covers the code you change (`kentico-web-development:content-retrieval`, `page-builder-structure`, `page-builder-widgets`, `design-to-content`, `design-validation`) and check every Xperience API you use in the Kentico Docs MCP. A change to `.cs` or `.cshtml` without both is sent back for review.';

/**
 * Get-FixPrompt: the fix brief. A gate's own reproduce command runs from the harness, which the builder cannot read,
 * so a gate blocker gets the workspace's verify command instead.
 */
export function getFixPrompt(blockers: readonly BlockerFinding[], stageId: string, attemptNumber = 1, skippedGates: readonly SkippedGate[] = []): string {
  const blocks = blockers.map((finding) => {
    const evidence = psString(finding.evidence);
    const lines = evidence.split(/\r?\n/).slice(0, 30);
    const source = psString(finding.source);
    const gate = GATE_SOURCE.exec(source);
    const reproduce = gate ? verifyCommand(gate[1]) : psString(finding.reproduce);
    const out = [
      `- Requirement: ${psString(finding.requirement)}`,
      `  Reported by: ${source}`,
      '  Evidence it is not met:',
      '  ```',
      ...lines.map((line) => `  ${line}`),
      '  ```',
    ];
    if (reproduce) out.push(`  Reproduce: ${reproduce}`);
    return out.join('\n');
  });

  let gateIds = blockers.map((b) => GATE_SOURCE.exec(psString(b.source))?.[1]).filter((id): id is string => Boolean(id));
  if (gateIds.length === 0) gateIds = ['static', 'build', 'unit', 'ci-xml', 'smoke'];
  return [
    `Verification of stage ${stageId} found the following requirements are not met (fix attempt ${attemptNumber}).`,
    'This brief replaces any earlier fix instruction in this conversation: work only on what it lists, and do not finish an earlier, interrupted fix - everything not listed here already passed.',
    '',
    blocks.join('\n\n'),
    '',
    // D-14: only when gates were skipped, so a brief without skips reads exactly as the POC's did.
    ...(skippedGates.length > 0 ? [
      `Not checked yet, because a gate they need did not pass: ${skippedGates.map((s) => `${s.gate} (needs ${s.because.join(', ')})`).join(', ')}. The harness runs them in the next pass, once the requirements above are met.`,
      '',
    ] : []),
    'Make the workspace meet these requirements. Do not regress anything else.',
    BEST_PRACTICE,
    'Never delete or unpublish a page or content item only to make a count match: when there is one page more than the spec expects, say so and stop, because the spec, not the site, may be what is wrong.',
    `Then run the gates that reported them: \`${verifyCommand([...new Set(gateIds)].join(','))}\``,
    '(output to a file, because the site launcher keeps a captured pipe open) and make them green before you finish.',
    'The harness runs every gate again the moment you finish.',
  ].join('\n');
}

/**
 * Copy-GateLogToWorkspace: copies each failed gate's log into <workspace>/.harness/gates, the only place a builder
 * session may read, and returns the results with logPath pointing there. Passed results are returned as they are.
 */
export async function copyGateLogToWorkspace(gateResults: readonly unknown[], workspacePath: string): Promise<unknown[]> {
  const gateFolder = path.join(workspacePath, '.harness', 'gates');
  await mkdir(gateFolder, { recursive: true });
  const out: unknown[] = [];
  for (const result of gateResults) {
    if (psTruthy(getPropertyValue(result, 'passed', false))) {
      out.push(result);
      continue;
    }
    const gate = psString(getPropertyValue(result, 'gate'));
    const sourceLog = psString(getPropertyValue(result, 'logPath'));
    if (sourceLog && isFile(sourceLog)) await copyFile(sourceLog, path.join(gateFolder, `${gate}.log`));
    out.push({ ...(isPlainObject(result) ? result : {}), logPath: `.harness/gates/${gate}.log` });
  }
  return out;
}

/** Get-RevisionPrompt: the owner's brief for a green stage, wrapped in the rules that keep the rest of the stage intact. */
export function getRevisionPrompt(stageId: string, brief: string): string {
  return [
    `Revision of stage ${stageId}. The stage is green and committed; the site owner asked for the changes below.`,
    '',
    'Make exactly these changes. Do not touch pages, content items, code or tests the brief does not name, and never merge or delete existing content items to make something pass.',
    BEST_PRACTICE,
    'Content changes go through the Management API (`pwsh -File tools/Invoke-ManagementApi.ps1`); serialize them with the site stopped (`dotnet run --no-build --no-launch-profile --kxp-ci-store`) and commit with a message that starts with `revise:`.',
    'Then run `pwsh -File scripts/verify.ps1 > claude-local-artifacts/verify.log 2>&1; cat claude-local-artifacts/verify.log` (output to a file, because the site launcher keeps a captured pipe open) and make it green before you finish. The harness runs every gate again the moment you finish.',
    '',
    "## The owner's brief",
    '',
    dotnetTrim(brief),
  ].join('\n');
}

/**
 * Whether this run already started a fix of the stage (a `wp-start` of a `fix*` package). The next fix then starts a
 * fresh session: the earlier conversation still holds the interrupted brief, and eventsite 04 finished that one
 * (merging stage 02 content) when handed the next.
 */
export function hasStartedFix(runDir: string, stageId: string): boolean {
  return getJournalEvents(runDir, { event: 'wp-start', stageId }).some((e) => /^fix/i.test(psString(e.workPackageId)));
}
