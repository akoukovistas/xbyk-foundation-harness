// Runs a judge over a built stage and keeps its verdict. Port of scripts/Invoke-StageJudge.ps1 and of
// ConvertTo-JudgeSummary and the merged verdict in scripts/Invoke-StagePipeline.ps1.
//
// Two kinds: the static judge is sandboxed and read-only (--safe-mode --strict-mcp-config, Read/Glob/Grep plus
// `dotnet build`) and grades what a reader can see; the runtime judge drives the running site through the Playwright
// MCP and grades only what rendering can show (never --strict-mcp-config: that would drop the Playwright server).
// The verdict is recomputed deterministically - fail iff a finding is a blocker - and the judge must grade every
// acceptance id exactly once. The criteria come from runs/<runId>/stages/<stageId>, outside the writable workspace,
// and their SHA-256 is re-verified before the judge runs.
import { createHash, randomUUID } from 'node:crypto';
import { readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { judgeArguments, judgeRetryArguments, type Effort } from '../claude/arguments.ts';
import { parseMcpListOutput } from '../claude/mcp-list.ts';
import { getClaudeProperty, getClaudeResultText, isFile } from '../claude/result.ts';
import { copySessionTranscript, getClaudeRunOutcome, invokeClaudeHeadless, transcriptWarning } from '../claude/runner.ts';
import { newClaudeSessionId } from '../claude/session.ts';
import { roundTripTimestamp, writeJournalEvent } from '../core/journal.ts';
import { getPropertyValue, isPlainObject, psArray, psDouble, psString, readJsonFile, writeJsonFile } from '../core/json.ts';
import { runNative } from '../core/proc.ts';
import { dotnetTrim, getTruncatedText, readTextFile } from '../core/text.ts';
import { getJudgeGradedAcceptanceId } from '../spec/judge-ids.ts';
import { newLikenessAcceptance } from '../spec/likeness.ts';
import { expandPromptTemplateFile } from '../template/expand.ts';
import { newPromptValueMap, newRequirementBullet } from '../template/values.ts';
import type { PipelineContext } from './context.ts';
import { retryWaitMinutes } from './work-packages.ts';

export type JudgeKind = 'static' | 'runtime';

/** Contract section 6, as a JSON Schema so --json-schema can enforce it. Kept byte for byte: it is rendered into prompts. */
export const VERDICT_SCHEMA = `{
  "type": "object",
  "required": ["verdict", "summary", "findings", "checkedRequirements"],
  "additionalProperties": false,
  "properties": {
    "verdict": { "type": "string", "enum": ["pass", "fail"] },
    "summary": { "type": "string" },
    "findings": {
      "type": "array",
      "items": {
        "type": "object",
        "required": ["requirement", "severity", "evidence"],
        "additionalProperties": false,
        "properties": {
          "requirement": { "type": "string" },
          "severity": { "type": "string", "enum": ["blocker", "minor"] },
          "evidence": { "type": "string" }
        }
      }
    },
    "checkedRequirements": {
      "type": "array",
      "items": {
        "type": "object",
        "required": ["id", "requirement", "status"],
        "additionalProperties": false,
        "properties": {
          "id": { "type": "string" },
          "requirement": { "type": "string" },
          "status": { "type": "string", "enum": ["met", "unmet", "unverifiable"] }
        }
      }
    }
  }
}`;

/** What a judge run records (judge-<kind>-<attempt>.json). */
export interface JudgeRecord {
  stageId: string;
  kind: JudgeKind;
  attempt: number;
  verdict: 'pass' | 'fail';
  judgeReportedVerdict?: string;
  skipped?: boolean;
  summary: string;
  findings: unknown[];
  checkedRequirements: unknown[];
  requiredIds?: string[];
  coverageProblems?: string[];
  blockerCount: number;
  sessionId?: string;
  wallClockSeconds?: number;
  costUsd?: number;
  model?: string;
  effort?: string;
  startedAtUtc?: string;
  finishedAtUtc?: string;
  promptFile?: string;
  stdoutFile?: string;
  dryRun?: boolean;
}

/** Get-CriteriaHash: SHA-256 (upper-case hex, as Get-FileHash) of every file under a folder, keyed by relative path. */
export async function getCriteriaHash(root: string): Promise<Record<string, string>> {
  const files: string[] = [];
  const walk = async (dir: string) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile()) files.push(full);
    }
  };
  await walk(root);
  // Sort-Object FullName: culture-aware, case-insensitive.
  files.sort((a, b) => a.localeCompare(b, 'en-US', { sensitivity: 'accent' }));
  const map: Record<string, string> = {};
  for (const file of files) {
    map[path.relative(root, file).split(path.sep).join('/')] = createHash('sha256').update(await readFile(file)).digest('hex').toUpperCase();
  }
  return map;
}

/** The content-model documents the spec names, inlined. No other document under content_model/ is graded. */
export async function getContentModelBody(stageInputPath: string, spec: unknown): Promise<string> {
  const documents = psArray(getPropertyValue(spec, 'contentModelDocs', []));
  if (documents.length === 0) return '(No content model documents are named for this stage.)';
  const sections: string[] = [];
  for (const document of documents) {
    const name = psString(document);
    const file = path.join(stageInputPath, 'build_resources', 'content_model', name);
    if (!isFile(file)) {
      sections.push(`## ${name}\n\n(missing from the stage inputs)`);
      continue;
    }
    sections.push(`## ${name}\n\n${dotnetTrim(await readTextFile(file))}`);
  }
  return sections.join('\n\n');
}

/** A table of what the deterministic gates already established, so the judge does not re-litigate a mechanical check. */
export async function getGateResultBody(evidencePath: string): Promise<string> {
  const gateDirectory = path.join(evidencePath, 'gates');
  let names: string[] = [];
  try {
    names = (await readdir(gateDirectory, { withFileTypes: true }))
      .filter((entry) => entry.isFile() && /^gate-.*\.json$/i.test(entry.name))
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b, 'en-US', { sensitivity: 'accent' }));
  } catch {
    // No gate has run yet.
  }
  if (names.length === 0) return '(No deterministic gate has run for this stage yet.)';
  const lines = ['| Gate | Passed | Findings |', '| --- | --- | --- |'];
  for (const name of names) {
    const result = await readJsonFile(path.join(gateDirectory, name));
    const findings = psArray(getPropertyValue(result, 'findings', []));
    const summary = findings.length === 0
      ? '-'
      : findings.map((f) => `${psString(getPropertyValue(f, 'severity'))}: ${psString(getPropertyValue(f, 'requirement'))}`).join('; ');
    lines.push(`| ${psString(getPropertyValue(result, 'gate'))} | ${psString(getPropertyValue(result, 'passed'))} | ${summary} |`);
  }
  lines.push('');
  lines.push('These were verified mechanically. A requirement whose gate passed may not be marked unmet unless you present new evidence that the gate itself is wrong, and name the gate. A failed gate is already a blocker; your job is what only a reader can see.');
  return lines.join('\n');
}

/** `git diff --name-status <tag>..HEAD` in the workspace, or `git ls-files` when there is no previous tag. */
export async function getChangedFileBody(workspacePath: string, tag?: string | null): Promise<string> {
  const args = tag ? ['diff', '--name-status', `${tag}..HEAD`] : ['ls-files'];
  const logFile = path.join(tmpdir(), `judge-changed-${randomUUID().replace(/-/g, '')}.log`);
  let body = '';
  try {
    body = dotnetTrim((await runNative('git', args, { cwd: workspacePath, logFile, timeoutMs: 5 * 60_000 })).stdout);
  } catch {
    body = '';
  } finally {
    await rm(logFile, { force: true });
  }
  if (!body) return '(no changes recorded)';
  return getTruncatedText(body, 8000);
}

/** ConvertFrom-VerdictText: the judge's final message as a verdict, tolerating markdown fences; null when off-schema. */
export function parseVerdictText(text: string | null | undefined, warn: (message: string) => void = () => {}): Record<string, unknown> | null {
  if (!text) return null;
  const trimmed = dotnetTrim(text).replace(/^```(json)?\s*/i, '').replace(/\s*```$/i, '');
  let verdict: unknown;
  try {
    verdict = JSON.parse(trimmed);
  } catch (error) {
    warn(`Judge output is not valid JSON: ${(error as Error).message}`);
    return null;
  }
  if (!isPlainObject(verdict)) {
    warn('Judge output JSON does not match the verdict schema (verdict/findings).');
    return null;
  }
  const verdictValue = psString(getPropertyValue(verdict, 'verdict'));
  // Membership, not a null test: "no findings" is the shape of a pass.
  if (!['pass', 'fail'].includes(verdictValue.toLowerCase()) || !Object.hasOwn(verdict, 'findings')) {
    warn('Judge output JSON does not match the verdict schema (verdict/findings).');
    return null;
  }
  const invalid = psArray(getPropertyValue(verdict, 'findings', [])).filter((f) => !['blocker', 'minor'].includes(psString(getPropertyValue(f, 'severity')).toLowerCase()));
  if (invalid.length > 0) {
    warn(`Judge output has ${invalid.length} finding(s) with a severity outside the schema (blocker|minor).`);
    return null;
  }
  return verdict;
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Test-VerdictCoverage: the acceptance ids the judge did not grade exactly once (by id, or named in the requirement). */
export function testVerdictCoverage(requiredIds: readonly string[], verdict: unknown): string[] {
  const checked = psArray(getPropertyValue(verdict, 'checkedRequirements', []));
  const problems: string[] = [];
  for (const id of requiredIds) {
    const pattern = new RegExp(escapeRegExp(id), 'i');
    const matches = checked.filter((item) => psString(getPropertyValue(item, 'id')).toLowerCase() === id.toLowerCase()
      || pattern.test(psString(getPropertyValue(item, 'requirement'))));
    if (matches.length === 0) problems.push(`${id} was not graded`);
    else if (matches.length > 1) problems.push(`${id} was graded ${matches.length} times`);
  }
  return problems;
}

/** ConvertTo-JudgeSummary: the judge fields a stage record keeps; a judge without a cost (nothing to grade) reads as 0. */
export function toJudgeSummary(judge: unknown): { kind: unknown; verdict: unknown; blockerCount: unknown; costUsd: unknown } {
  return {
    kind: getPropertyValue(judge, 'kind'),
    verdict: getPropertyValue(judge, 'verdict'),
    blockerCount: getPropertyValue(judge, 'blockerCount', 0),
    costUsd: getPropertyValue(judge, 'costUsd', 0),
  };
}

/** The merged verdict of one attempt's judges (judge-merged-<attempt>.json). */
export function mergeJudgeVerdicts(stageId: string, attempt: number, judges: readonly unknown[]): Record<string, unknown> {
  return {
    stageId,
    attempt,
    verdict: judges.some((j) => getPropertyValue(j, 'verdict') === 'fail') ? 'fail' : 'pass',
    judges: judges.map(toJudgeSummary),
    findings: judges.flatMap((j) => psArray(getPropertyValue(j, 'findings', []))).filter(Boolean),
    checkedRequirements: judges.flatMap((j) => psArray(getPropertyValue(j, 'checkedRequirements', []))).filter(Boolean),
  };
}

export interface JudgeOptions {
  stageId: string;
  specPath: string;
  /** runs/<runId>/stages/<stageId>: the authoritative, non-writable criteria. */
  stageInputPath: string;
  evidencePath: string;
  kind: JudgeKind;
  model?: string;
  effort?: Effort;
  maxBudgetUsd?: number;
  timeoutMinutes?: number;
  attempt?: number;
  /** Tag of the previous green stage; the judge grades the delta since it. */
  previousTag?: string | null;
  /** A SHA-256 map recorded earlier; the criteria are re-verified against it. */
  criteriaHashPath?: string | null;
}

/** Invoke-StageJudge.ps1: one judge, journaled as `judge` start and end, its record written and returned. */
export async function runJudge(ctx: PipelineContext, options: JudgeOptions): Promise<JudgeRecord> {
  const kind = options.kind;
  const model = options.model ?? 'opus';
  const effort = options.effort ?? 'medium';
  const maxBudgetUsd = options.maxBudgetUsd ?? 8;
  const timeoutMinutes = options.timeoutMinutes ?? 25;
  const attempt = options.attempt ?? 1;
  const workspacePath = ctx.workspacePath;
  const stageInputPath = path.resolve(options.stageInputPath);
  const evidencePath = path.resolve(options.evidencePath);
  const spec = await readJsonFile(options.specPath, { preserveNumbers: true });

  // The builder can write anywhere in its workspace, so the criteria are checked before they are used.
  const criteriaHash = await getCriteriaHash(stageInputPath);
  if (options.criteriaHashPath && isFile(options.criteriaHashPath)) {
    const recorded = ((await readJsonFile(options.criteriaHashPath)) ?? {}) as Record<string, string>;
    const changed = Object.keys(criteriaHash).filter((key) => key in recorded && recorded[key] !== criteriaHash[key]);
    const removed = Object.keys(recorded).filter((key) => !(key in criteriaHash));
    if (changed.length > 0 || removed.length > 0) {
      throw new Error(`The grading criteria under ${stageInputPath} changed since the run started (changed: ${changed.join(', ')}; removed: ${removed.join(', ')}). Refusing to judge.`);
    }
  } else {
    await writeJsonFile(path.join(evidencePath, 'criteria-hash.json'), criteriaHash);
  }

  const requiredIds = getJudgeGradedAcceptanceId(spec, kind);
  const acceptanceItems: unknown[] = psArray(getPropertyValue(spec, 'acceptance', [])).filter((item) => requiredIds.includes(psString(getPropertyValue(item, 'id'))));
  const likeness = kind === 'runtime' ? newLikenessAcceptance(spec) : null;
  if (likeness && !requiredIds.includes(likeness.id)) {
    requiredIds.push(likeness.id);
    acceptanceItems.push(likeness);
  }

  if (requiredIds.length === 0) {
    ctx.log.info(`No ${kind}-judge acceptance items in ${options.stageId}; skipping the ${kind} judge.`);
    const empty: JudgeRecord = {
      stageId: options.stageId, kind, attempt, verdict: 'pass', skipped: true,
      summary: `No acceptance item names the ${kind} judge.`, findings: [], checkedRequirements: [], blockerCount: 0,
    };
    await writeJsonFile(path.join(evidencePath, `judge-${kind}-${attempt}.json`), empty);
    return empty;
  }

  const judgesDir = path.join(ctx.harnessRoot, 'packs', '_shared', 'judges');
  const runtimeTemplate = path.join(judgesDir, 'runtime-judge-prompt-template.md');
  const templatePath = kind === 'runtime' && isFile(runtimeTemplate) ? runtimeTemplate : path.join(judgesDir, 'judge-prompt-template.md');

  // Judging likeness from HTML source passed associationsite.example pages missing whole photo and logo sections; the judge reads these.
  const shotStage = psString(getPropertyValue(spec, 'stageId', 'stage'));
  let shots: string[] = [];
  try {
    shots = (await readdir(path.join(workspacePath, '.harness', 'design-shots', shotStage), { withFileTypes: true }))
      .filter((entry) => entry.isFile() && /\.png$/i.test(entry.name))
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b, 'en-US', { sensitivity: 'accent' }))
      .map((name) => `- \`.harness/design-shots/${shotStage}/${name}\``);
  } catch {
    // The design gate did not run its likeness check.
  }

  const values = newPromptValueMap(spec, {
    DESIGN_SHOTS: shots.length > 0 ? shots.join('\n') : '- (none: the design gate did not run its likeness check)',
    REQUIREMENTS: newRequirementBullet(psArray(getPropertyValue(spec, 'acceptance', []))),
    ACCEPTANCE_JUDGE: newRequirementBullet(acceptanceItems),
    CONTENT_MODEL: await getContentModelBody(stageInputPath, spec),
    SCHEMA: VERDICT_SCHEMA,
    GATE_RESULTS: await getGateResultBody(evidencePath),
    CHANGED_FILES: await getChangedFileBody(workspacePath, options.previousTag),
    WORKSPACE_TOOLS: 'tools/Restart-Site.ps1, scripts/regen-models.ps1, scripts/verify.ps1, tools/Invoke-ManagementApi.ps1',
  });
  const judgePrompt = await expandPromptTemplateFile(templatePath, { values, spec });
  const outputBaseName = `judge-${kind}-${attempt}`;
  const promptPath = path.join(evidencePath, `${outputBaseName}.prompt.md`);
  await writeFile(promptPath, `${judgePrompt}\n`, 'utf8');

  const sessionId = newClaudeSessionId();
  let playwrightConfigPath: string | null = null;
  if (kind === 'runtime') {
    const machineMcp = ctx.dryRun ? new Map([['playwright', 'connected']]) : await machineMcpServers(ctx);
    const hasPlaywright = [...machineMcp.entries()].some(([name, state]) => /playwright/i.test(name) && state === 'connected');
    if (!hasPlaywright) {
      playwrightConfigPath = path.join(evidencePath, 'mcp-playwright.json');
      await writeJsonFile(playwrightConfigPath, { mcpServers: { playwright: { type: 'stdio', command: 'npx', args: ['@playwright/mcp@latest'] } } });
    }
  }
  const argumentList = judgeArguments({ kind, verdictSchema: VERDICT_SCHEMA, model, effort, maxBudgetUsd, playwrightConfigPath });
  const env: Record<string, string> = {};
  if (ctx.dryRun) {
    env.CLAUDE_STUB_ROLE = 'judge';
    env.CLAUDE_STUB_JUDGE_IDS = requiredIds.join(',');
  }

  writeJournalEvent(ctx.runDir, 'judge', { stageId: options.stageId, data: { kind, attempt, phase: 'start', sessionId, gradedIds: requiredIds } });
  ctx.log.info(`Judge (${kind}) ${options.stageId} attempt ${attempt} (${model}/${effort}), grading ${requiredIds.length} acceptance item(s)`);
  const claude = { dryRun: ctx.dryRun, command: ctx.claudeCommand, warn: ctx.log.warn };
  const invoke = (retry: number) => {
    const baseName = retry === 0 ? outputBaseName : `${outputBaseName}-limit${retry}`;
    return invokeClaudeHeadless({
      ...claude,
      workspacePath,
      promptFile: retry === 0 ? promptPath : limitPromptPath,
      // A retry continues the conversation the limit cut off, with the judge's own tools.
      argumentList: retry === 0 ? argumentList : [...argumentList, '--resume', sessionId],
      timeoutMinutes,
      outputBaseName: baseName,
      evidencePath,
      sessionId: retry === 0 ? sessionId : null,
      outputFormat: 'stream-json',
      env,
      debugFile: path.join(evidencePath, `${baseName}.debug.log`),
    });
  };
  const limitPromptPath = path.join(evidencePath, `${outputBaseName}.limit-prompt.md`);
  let run = await invoke(0);
  let outcome = await getClaudeRunOutcome(run, { warn: ctx.log.warn });
  let totalCostUsd = psDouble(getClaudeProperty(outcome.claudeResult, 'total_cost_usd', 0));
  // A usage limit is not a verdict: wait for it to reset and let the judge finish (kentico 02 failed both judges on
  // "You've hit your limit" and spent its last fix attempt on that).
  for (let retry = 1; outcome.terminalStateClass === 'rate-limit' && retry <= ctx.rateLimitRetries; retry++) {
    const waitMinutes = retryWaitMinutes(ctx, retry, run.rateLimitResetsAtUnix);
    ctx.log.warn(`The ${kind} judge of ${options.stageId} hit a rate limit; waiting ${waitMinutes} min, then retry ${retry} of ${ctx.rateLimitRetries}.`);
    await ctx.sleep(ctx.dryRun ? 1000 : waitMinutes * 60_000);
    await writeFile(limitPromptPath, `Your session was stopped by a usage limit, not because anything was wrong. Finish the grading the first message asked for and reply with the JSON object it requires.
`, 'utf8');
    run = await invoke(retry);
    outcome = await getClaudeRunOutcome(run, { warn: ctx.log.warn });
    totalCostUsd += psDouble(getClaudeProperty(outcome.claudeResult, 'total_cost_usd', 0));
  }
  const result = outcome.claudeResult;
  let verdict = parseVerdictText(getClaudeResultText(result), ctx.log.warn);
  let coverageProblems = verdict ? testVerdictCoverage(requiredIds, verdict) : [];

  if ((!verdict || coverageProblems.length > 0) && !run.timedOut) {
    const reason = !verdict
      ? 'Your previous reply was not valid JSON per the schema.'
      : `Your previous reply did not grade every acceptance id exactly once: ${coverageProblems.join('; ')}.`;
    ctx.log.warn(`Retrying the ${kind} judge once within the same session: ${reason}`);
    const retryPromptPath = path.join(evidencePath, `${outputBaseName}.retry-prompt.md`);
    await writeFile(retryPromptPath, `${reason}\nReply with only the JSON object required by the schema, and include exactly one checkedRequirements\nentry for each of these ids: ${requiredIds.join(', ')}.\n`, 'utf8');
    const retryRun = await invokeClaudeHeadless({
      ...claude,
      workspacePath,
      promptFile: retryPromptPath,
      argumentList: judgeRetryArguments({ model, effort, verdictSchema: VERDICT_SCHEMA }, sessionId),
      timeoutMinutes: 10,
      outputBaseName: `${outputBaseName}-retry`,
      evidencePath,
      outputFormat: 'stream-json',
      env,
    });
    const retryResult = (await getClaudeRunOutcome(retryRun, { warn: ctx.log.warn })).claudeResult;
    totalCostUsd += psDouble(getClaudeProperty(retryResult, 'total_cost_usd', 0));
    const retryVerdict = parseVerdictText(getClaudeResultText(retryResult), ctx.log.warn);
    if (retryVerdict) {
      verdict = retryVerdict;
      coverageProblems = testVerdictCoverage(requiredIds, verdict);
    }
  }

  await copySessionTranscript(evidencePath, sessionId, { warn: transcriptWarning({ dryRun: ctx.dryRun, command: ctx.claudeCommand }, ctx.log.warn) });

  let findings: unknown[] = psArray(getPropertyValue(verdict, 'findings', []));
  if (coverageProblems.length > 0) {
    // An incomplete grading is itself a blocker: a silently ungraded requirement is how a stage passes unlooked at.
    findings = [...findings, {
      requirement: `${kind} judge grades every acceptance item exactly once`,
      severity: 'blocker',
      evidence: `Coverage problems: ${coverageProblems.join('; ')}.`,
    }];
  }
  if (!verdict) {
    findings = [{
      requirement: `${kind} judge produces a schema-valid verdict`,
      severity: 'blocker',
      evidence: `The judge returned no parseable verdict (exit ${run.exitCode}, timedOut ${run.timedOut ? 'True' : 'False'}). See ${run.stdOutPath}.`,
    }];
  }

  // Deterministic pass rule: the harness decides, the judge's own verdict is advisory.
  const blockerCount = findings.filter((f) => psString(getPropertyValue(f, 'severity')).toLowerCase() === 'blocker').length;
  const computedVerdict = blockerCount > 0 ? 'fail' : 'pass';
  const reportedVerdict = psString(getPropertyValue(verdict, 'verdict'));
  if (reportedVerdict && computedVerdict !== reportedVerdict.toLowerCase()) {
    ctx.log.warn(`The judge said '${reportedVerdict}' but the findings imply '${computedVerdict}' (${blockerCount} blocker(s)); using '${computedVerdict}'.`);
  }

  const record: JudgeRecord = {
    stageId: options.stageId,
    kind,
    attempt,
    verdict: computedVerdict,
    judgeReportedVerdict: reportedVerdict,
    summary: psString(getPropertyValue(verdict, 'summary')),
    findings,
    checkedRequirements: psArray(getPropertyValue(verdict, 'checkedRequirements', [])),
    requiredIds,
    coverageProblems,
    blockerCount,
    sessionId,
    wallClockSeconds: run.wallClockSeconds,
    costUsd: totalCostUsd,
    model,
    effort,
    startedAtUtc: roundTripTimestamp(run.startedAtUtc),
    finishedAtUtc: roundTripTimestamp(),
    promptFile: promptPath,
    stdoutFile: run.stdOutPath,
    dryRun: ctx.dryRun,
  };
  const recordPath = path.join(evidencePath, `judge-${kind}-${attempt}.json`);
  await writeJsonFile(recordPath, record);
  writeJournalEvent(ctx.runDir, 'judge', {
    stageId: options.stageId,
    data: { kind, attempt, phase: 'end', verdict: computedVerdict, blockerCount, costUsd: totalCostUsd, recordFile: recordPath },
  });
  ctx.log.info(`Judge (${kind}) ${options.stageId} attempt ${attempt}: ${computedVerdict}, ${blockerCount} blocker(s), ${run.wallClockSeconds}s`);
  return record;
}

/** `claude mcp list` on this machine, as server -> state. */
async function machineMcpServers(ctx: PipelineContext): Promise<Map<string, string>> {
  const command = ctx.claudeCommand && ctx.claudeCommand.length > 0 ? [...ctx.claudeCommand] : ['claude'];
  const logFile = path.join(tmpdir(), `kfb-mcp-list-${randomUUID()}.log`);
  try {
    const run = await runNative(command[0], [...command.slice(1), 'mcp', 'list'], { cwd: ctx.workspacePath, logFile, timeoutMs: 5 * 60_000 });
    return parseMcpListOutput(`${run.stdout}\n${run.stderr}`);
  } catch {
    return new Map();
  } finally {
    await rm(logFile, { force: true });
  }
}
