// Renders BUILD-REPORT.md from build-result.json and the run's evidence. Port of scripts/New-BuildReport.ps1.
//
// The report is written for somebody who was not there: what was attempted, what is green, how each claim was
// established, what was downgraded, and what still needs a human. Nothing is marked complete on the strength of an
// intention.
import { existsSync, statSync } from 'node:fs';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { EOL } from 'node:os';
import path from 'node:path';

import { getClaudeToolUse } from '../claude/result.ts';
import { getJournalEvents } from '../core/journal.ts';
import { getPropertyValue, psArray, psString, psTruthy, readJsonFile } from '../core/json.ts';
import { roundHalfEven } from '../pipeline/numbers.ts';

const get = (input: unknown, name: string, fallback: unknown = null) => getPropertyValue(input, name, fallback);
const text = (input: unknown, name: string, fallback: unknown = null) => psString(get(input, name, fallback));

/** An ISO time as .NET's 'u' format prints it (ConvertFrom-Json reads ISO strings as dates): 2026-10-20 09:00:41Z. */
function universalSortable(value: unknown): string {
  const date = typeof value === 'string' ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) return psString(value);
  return date.toISOString().replace('T', ' ').replace(/\.\d+Z$/, 'Z');
}

async function listFiles(dir: string, pattern: RegExp): Promise<string[]> {
  try {
    return (await readdir(dir, { withFileTypes: true }))
      .filter((entry) => entry.isFile() && pattern.test(entry.name))
      .map((entry) => path.join(dir, entry.name))
      .sort((a, b) => a.localeCompare(b, 'en-US', { sensitivity: 'accent' }));
  } catch {
    return [];
  }
}

/** New-BuildReport.ps1: writes the report and returns its path. */
export async function buildReport(buildResultPath: string, outPath: string): Promise<string> {
  const result = await readJsonFile(buildResultPath);
  if (!result) throw new Error(`build-result.json not found: ${buildResultPath}`);
  const runPath = text(result, 'runPath');
  const stages = psArray(get(result, 'stages', []));
  const workspacePath = text(result, 'workspacePath');
  const green = stages.filter((s) => get(s, 'outcome') === 'green');
  const attempted = stages.filter((s) => get(s, 'outcome') !== 'skipped');
  const earlier = stages.filter((s) => psTruthy(get(s, 'earlier', false)));
  const totalSeconds = stages.reduce<number>((sum, s) => sum + Number(get(s, 'stageSeconds', 0)), 0);
  const downgrades = getJournalEvents(runPath, { event: 'downgrade' });
  // Only this invocation's: an interruption an earlier invocation hit was dealt with when the run was resumed.
  const journal = getJournalEvents(runPath);
  const lastStart = journal.map((e) => e.event).lastIndexOf('run-start');
  const interruptions = journal.slice(Math.max(0, lastStart)).filter((e) => e.event === 'interrupted');
  const lines: string[] = [];
  const add = (line = '') => lines.push(line);

  add(`# Build report - ${text(result, 'projectName')}`);
  add();
  add(`Run \`${text(result, 'runId')}\`, finished ${universalSortable(get(result, 'finishedAtUtc'))}.`);
  if (psTruthy(get(result, 'dryRun'))) {
    add();
    add('> **Dry run.** Every Claude session in this run was `stub/claude-stub.mjs`, not a model. Nothing below is evidence about build quality - it is evidence that the pipeline works.');
  }
  add();

  // ------------------------------------------------------------------ summary ---
  add('## Summary');
  add();
  add('| | |');
  add('| --- | --- |');
  add(`| Outcome | **${text(result, 'finalOutcome')}** |`);
  add(`| Stages attempted / green | ${attempted.length} / ${green.length}${earlier.length > 0 ? ` (${earlier.length} green before the last resume)` : ''} |`);
  add('| Human touches | 0 (the run is hands-off by construction; anything a human did is a downgrade below) |');
  add(`| Wall clock | ${psString(roundHalfEven(totalSeconds / 60, 1))} min across the stages |`);
  add(`| Cost | ${text(result, 'budget.spentUsd')} USD of a ${text(result, 'budget.capUsd')} USD cap${earlier.length > 0 || lastStart > 0 ? ', across every invocation of the run' : ''} |`);
  add(`| Workspace | \`${workspacePath}\` |`);
  add(`| Evidence | \`${runPath}\` |`);
  add(`| Harness commit | ${text(result, 'harnessCommit')} |`);
  add(`| Claude Code | ${text(result, 'claudeVersion')} |`);
  if (psTruthy(get(result, 'environment.xperience'))) add(`| Xperience by Kentico | ${text(result, 'environment.xperience')} |`);
  if (psTruthy(get(result, 'failureReason'))) {
    add();
    add(`**Why it is not green:** ${text(result, 'failureReason')}`);
  }
  add();

  // ---------------------------------------------------------------- per stage ---
  add('## Stages');
  add();
  add('| Stage | Outcome | Gates | Judges | Fixes | Cost (USD) | Minutes | Commit | Evidence |');
  add('| --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const stage of stages) {
    const gates = psArray(get(stage, 'gateResults', [])).filter(Boolean);
    // A minor gate always "passes"; saying so is the difference between evidence and a green row nobody should trust.
    const gateSummary = gates.length === 0 ? '-' : gates.map((g) => {
      const marker = psTruthy(get(g, 'skipped', false)) ? ' (skipped)' : !psTruthy(get(g, 'passed', false)) ? ' FAIL' : psTruthy(get(g, 'minor', false)) ? ' (advisory)' : '';
      return `${text(g, 'gate')}${marker}`;
    }).join(', ');
    const judges = psArray(get(stage, 'judges', [])).filter(Boolean);
    const judgeSummary = judges.length === 0 ? '-' : judges.map((j) => `${text(j, 'kind')}: ${text(j, 'verdict')} (${text(j, 'blockerCount')})`).join(', ');
    const minutes = roundHalfEven(Number(get(stage, 'stageSeconds', 0)) / 60, 1);
    const outcome = psTruthy(get(stage, 'earlier', false)) ? `${text(stage, 'outcome')} (before the last resume)`
      : get(stage, 'outcome') === 'skipped' && get(stage, 'reason') ? `skipped: ${text(stage, 'reason')}` : text(stage, 'outcome');
    add(`| ${text(stage, 'id')} | ${outcome} | ${gateSummary} | ${judgeSummary} | ${text(stage, 'fixAttempts', 0)} `
      + `| ${text(stage, 'costUsd', 0)} | ${psString(minutes)} | ${text(stage, 'commit', '-')} | \`${text(stage, 'evidencePath', '-')}\` |`);
  }
  add();

  // ------------------------------------------------------- work package detail ---
  add('## Work packages');
  add();
  add('| Stage | Package | Outcome | Terminal state | Session | Seconds | Cost (USD) |');
  add('| --- | --- | --- | --- | --- | --- | --- |');
  for (const stage of stages) {
    for (const wp of psArray(get(stage, 'workPackages', []))) {
      add(`| ${text(stage, 'id')} | ${text(wp, 'id')} | ${text(wp, 'outcome')} | ${text(wp, 'terminalStateClass')} | \`${text(wp, 'sessionId')}\` | ${text(wp, 'seconds')} | ${text(wp, 'costUsd')} |`);
    }
  }
  add();

  // ------------------------------------------------------- how it was verified ---
  add('## How the evidence was gathered');
  add();
  add('A 200 is not evidence that a page is correct, and a passing build is not evidence that a requirement is met. Each row says what kind of claim the check can support.');
  add();
  add('| Check | Kind | What it can and cannot establish |');
  add('| --- | --- | --- |');
  add('| `static`, `ci-xml`, `codegen`, `e2e-lint` | deterministic, file-level | Structure, identity and hygiene. Says nothing about how anything renders. |');
  add('| `build`, `unit`, `ci-store` | deterministic, toolchain | The solution compiles, the tests pass, the content round-trips. Says nothing about content correctness. |');
  add('| `boot`, `smoke` | runtime, HTTP | Every route answers with a distinct title and the right language. A 200 with invisible text still passes. |');
  add('| `e2e`, `a11y`, `design` | runtime, browser | Computed styles, interaction, accessibility and design distance. This is where invisible text and layout regressions are caught. |');
  add('| static judge | qualitative, file-level | Whether a reader of the code would say the requirement is met. Marks rendering questions `unverifiable`. |');
  add('| runtime judge | qualitative, browser | Only the acceptance items the static judge cannot see: rendering, interaction, brand likeness. |');
  add();

  // ---------------------------------------------------------- acceptance table ---
  add('## Acceptance checks');
  add();
  let anyAcceptance = false;
  for (const stage of stages) {
    const evidencePath = text(stage, 'evidencePath');
    if (!evidencePath) continue;
    const spec = await readJsonFile(path.join(evidencePath, 'stage-spec.resolved.json'));
    const acceptance = psArray(get(spec, 'acceptance', []));
    if (acceptance.length === 0) continue;
    anyAcceptance = true;

    const graded = new Map<string, string>();
    for (const file of await listFiles(evidencePath, /^judge-.*\.json$/i)) {
      for (const checked of psArray(get(await readJsonFile(file), 'checkedRequirements', []))) {
        const id = text(checked, 'id');
        if (id) graded.set(id, text(checked, 'status'));
      }
    }
    const gateStatus = new Map<string, { passed: boolean; minor: boolean; skippedBecause: string | null }>();
    for (const gate of psArray(get(stage, 'gateResults', [])).filter(Boolean)) {
      gateStatus.set(text(gate, 'gate'), {
        passed: psTruthy(get(gate, 'passed')),
        minor: psTruthy(get(gate, 'minor', false)),
        skippedBecause: psTruthy(get(gate, 'skipped', false)) ? psArray(get(gate, 'skippedBecause', [])).map(String).join(', ') : null,
      });
    }

    add(`### ${text(stage, 'id')}`);
    add();
    add('| Id | Check | Graded by | Status |');
    add('| --- | --- | --- | --- |');
    for (const item of acceptance) {
      const id = text(item, 'id');
      const gate = text(item, 'gate');
      const status = gateStatus.get(gate);
      const statusText = graded.has(id) ? graded.get(id)!
        : !status ? 'not established (the gate did not run)'
        : status.skippedBecause !== null ? `not established (the gate was skipped: ${status.skippedBecause || 'a gate it needs'} did not pass)`
        : !status.passed ? 'unmet (gate failed)'
        // An advisory gate cannot fail, so its pass establishes nothing about the requirement.
        : status.minor ? 'not established (the gate is advisory for this stage)'
        : 'met (gate passed)';
      add(`| ${id} | ${text(item, 'text')} | ${gate} | ${statusText} |`);
    }
    add();
  }
  if (!anyAcceptance) {
    add('No stage spec with acceptance items was resolved in this run.');
    add();
  }

  // ------------------------------------------------------------------ feedback ---
  add('## Feedback sent to Kentico');
  add();
  const feedbackRows: string[] = [];
  for (const stage of stages) {
    const evidencePath = text(stage, 'evidencePath');
    if (!evidencePath || !existsSync(evidencePath) || !statSync(evidencePath).isDirectory()) continue;
    for (const file of await listFiles(evidencePath, /\.out\.jsonl$/i)) {
      for (const submission of await getClaudeToolUse(file, 'mcp__kentico-feedback__submit_feedback')) {
        let summary = psString(getPropertyValue(submission, 'content', null, { objects: 'pscustomobject' })).replace(/\s+/g, ' ').replace(/\|/g, '/').trim();
        if (summary.length > 140) summary = `${summary.slice(0, 137)}...`;
        const session = path.basename(file).replace(/\.jsonl$/i, '').replace(/\.out$/i, '');
        const surface = psString(getPropertyValue(submission, 'surface', null, { objects: 'pscustomobject' }));
        const category = psString(getPropertyValue(submission, 'category', '-', { objects: 'pscustomobject' }));
        feedbackRows.push(`| ${session} | ${surface} | ${category} | ${summary} |`);
      }
    }
  }
  if (feedbackRows.length === 0) {
    add('No session submitted feedback through the `kentico-feedback` MCP (not registered, or nothing to report).');
  } else {
    add(`${feedbackRows.length} submission(s). The full text is in each session's \`*.out.jsonl\`.`);
    add();
    add('| Session | Surface | Category | Feedback |');
    add('| --- | --- | --- | --- |');
    feedbackRows.forEach((row) => add(row));
  }
  add();

  // --------------------------------------------------------------- downgrades ---
  add('## Downgrades');
  add();
  if (downgrades.length === 0) {
    add('None: every capability the build depends on was available.');
  } else {
    add('| # | Capability | Why | What it costs |');
    add('| --- | --- | --- | --- |');
    for (const d of downgrades) add(`| ${text(d, 'number')} | ${text(d, 'capability')} | ${text(d, 'reason')} | ${text(d, 'consequence')} |`);
  }
  add();

  // -------------------------------------------------------------- human review ---
  add('## Needs a human');
  add();
  const humanItems: string[] = downgrades.map((d) => `${text(d, 'capability')}: ${text(d, 'consequence')}`);
  for (const stage of stages) {
    // A skipped stage is a scope decision (no extra languages, no second channel), not something to review.
    if (get(stage, 'outcome') === 'green' || get(stage, 'outcome') === 'skipped') continue;
    humanItems.push(`Stage ${text(stage, 'id')} is ${text(stage, 'outcome')}; read its evidence under \`${text(stage, 'evidencePath')}\`.`);
  }
  for (const interruption of interruptions) humanItems.push(`The run was interrupted: ${text(interruption, 'reason')}`);
  if (humanItems.length === 0) add('Nothing. Machine-translated content, if any, is listed per stage in the workspace under `docs/`.');
  else humanItems.forEach((item) => add(`- ${item}`));
  add();

  // --------------------------------------------------------------- next steps ---
  add('## Next steps');
  add();
  add(`1. Open the workspace: \`${workspacePath}\`. \`pwsh tools/Start-Site.ps1\` starts it, \`pwsh tools/Get-SiteStatus.ps1\` says whether it is up.`);
  add('2. Read `CLAUDE.md` in the workspace first; it records the platform traps and the sanctioned commands.');
  add('3. `pwsh scripts/verify.ps1` re-runs the same gates this report is built from.');
  add(`4. Every session's prompt, stdout, stderr, debug log and transcript is under \`${runPath}/evidence/\`; \`run-journal.jsonl\` is the timeline.`);
  add();

  await mkdir(path.dirname(path.resolve(outPath)), { recursive: true });
  await writeFile(outPath, `${lines.join('\n')}${EOL}`, 'utf8');
  return outPath;
}
