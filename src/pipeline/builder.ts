// Runs ONE work package as a headless Claude session in the workspace, classifies how it ended and keeps every piece
// of evidence whatever the outcome. Port of scripts/Invoke-StageBuilder.ps1.
//
// The session id is pre-assigned, so the transcript and a later --resume survive a killed process. The management
// secret reaches the child only. Permission mode is acceptEdits, not auto: under auto with --permission-prompts none a
// plain Write is silently denied (exit 0, is_error false, permission_denials populated, no file written).
//
// Where the POC ran this as a child pwsh process per package, it is an async call here: the orchestrator is the one
// journal writer (D-05), and a package's wp-start and wp-end are written by this function as before.
import { existsSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { builderArguments, collectAllowedTools, reviewArguments, type Effort } from '../claude/arguments.ts';
import { getBestPracticeUse, getClaudeProperty, getClaudeResultText, isFile, type BestPracticeUse } from '../claude/result.ts';
import { copySessionTranscript, getClaudeRunOutcome, getClaudeVersion, invokeClaudeHeadless, transcriptWarning } from '../claude/runner.ts';
import { newClaudeSessionId } from '../claude/session.ts';
import { writeJournalEvent } from '../core/journal.ts';
import { getPropertyValue, psDouble, psString, psTruthy, readJsonFile, writeJsonFile } from '../core/json.ts';
import { getTruncatedText } from '../core/text.ts';
import type { PipelineContext } from './context.ts';

/** How a work package ended, as builder-<id>-<attempt>.result.json records it. */
export interface BuilderRecord {
  stageId: string;
  workPackageId: string;
  attempt: number;
  workspacePath?: string;
  sessionId: string | null;
  resumedSessionId?: string | null;
  startedAtUtc?: string;
  finishedAtUtc?: string;
  wallClockSeconds: number;
  /** 'completed', a terminal-state class, or 'no-result' / 'resume-lost' from the work-package loop. */
  outcome: string;
  terminalStateClass: string;
  exitCode?: number;
  timedOut?: boolean;
  idleTimedOut?: boolean;
  model?: string;
  effort?: string;
  claudeVersion?: string | null;
  numTurns?: unknown;
  totalCostUsd: number;
  usage?: unknown;
  isError?: boolean;
  terminalReason?: unknown;
  bestPractice?: unknown;
  permissionDenials?: string[];
  rateLimitEvents?: number;
  rateLimitResetsAtUnix?: number;
  /** What the attempts before this one spent (retries of the same session key); only set when there were any. */
  earlierAttemptsCostUsd?: number;
  /** Seconds the machine was asleep during the session; only present when it was. */
  suspendedSeconds?: number;
  resultText: string;
  maxBudgetUsd?: number;
  timeoutMinutes?: number;
  idleTimeoutMinutes?: number;
  promptFile?: string;
  stdoutFile?: string;
  stderrFile?: string;
  debugFile?: string;
  transcriptFile?: string | null;
  command?: string;
  dryRun?: boolean;
  /** Set on a record a resume kept from an earlier run. */
  keptFromEarlierRun?: boolean;
}

export interface BuilderOptions {
  stageId: string;
  /** The session key, e.g. '02.1', '02.4-2', 'fix1', 'revise'. */
  workPackageId: string;
  promptFile: string;
  evidencePath: string;
  /** Stage inputs exposed read-only through --add-dir. */
  buildResourcesPath?: string | null;
  model?: string;
  effort?: Effort;
  /** 0 = no cap. */
  maxBudgetUsd?: number;
  timeoutMinutes?: number;
  idleTimeoutMinutes?: number;
  sessionId?: string;
  /** Resume this session instead of starting a new one. */
  resumeSessionId?: string | null;
  forkSession?: boolean;
  attempt?: number;
  fallbackModel?: string | null;
}

let claudeVersion: Promise<string | null> | undefined;

/** The CLI version for a builder record, asked once per process ('stub' in a dry run). */
function builderClaudeVersion(ctx: PipelineContext): Promise<string | null> {
  if (ctx.dryRun) return Promise.resolve('stub');
  claudeVersion ??= getClaudeVersion({ command: ctx.claudeCommand });
  return claudeVersion;
}

function bestPracticeReviewPrompt(use: BestPracticeUse): string {
  const files = use.codeFiles.slice(0, 12).map((file) => path.win32.basename(path.posix.basename(file))).join(', ');
  return [
    `You changed ${use.codeFiles.length} Xperience code file(s) in this session (${files}) but used the Kentico Docs MCP ${use.docsMcpCalls} time(s) and loaded ${use.pluginSkills.length} KentiCopilot skill(s).`,
    'Review those changes against Kentico best practice now, in this session:',
    '1. Load the kentico-web-development skills that cover what you changed: content-retrieval (content queries, IContentRetriever), page-builder-structure and page-builder-widgets (templates, sections, widgets, properties), design-to-content and design-validation (views built from the design).',
    '2. Look up each Xperience API, attribute and registration you used in the Kentico Docs MCP and check you used it the documented way.',
    '3. Fix every deviation, run `pwsh -File scripts/verify.ps1 > claude-local-artifacts/verify.log 2>&1; cat claude-local-artifacts/verify.log` and make it green.',
    'Finish with one line per changed file: OK, or what you corrected and which skill or docs page said so.',
  ].join('\n');
}

/** Invoke-StageBuilder.ps1: one work package, journaled as wp-start and wp-end, with its result record written. */
export async function runBuilder(ctx: PipelineContext, options: BuilderOptions): Promise<BuilderRecord> {
  const model = options.model ?? 'opus';
  const effort = options.effort ?? 'high';
  const maxBudgetUsd = options.maxBudgetUsd ?? 0;
  const timeoutMinutes = options.timeoutMinutes ?? 120;
  const idleTimeoutMinutes = options.idleTimeoutMinutes ?? 20;
  const attempt = options.attempt ?? 1;
  const workspacePath = ctx.workspacePath;
  if (!isFile(options.promptFile)) throw new Error(`Prompt file not found: ${options.promptFile}`);

  const evidencePath = path.resolve(options.evidencePath);
  await mkdir(evidencePath, { recursive: true });
  let sessionId: string | null = options.sessionId || newClaudeSessionId();
  const outputBaseName = `builder-${options.workPackageId}-${attempt}`;
  const debugFile = path.join(evidencePath, `${outputBaseName}.debug.log`);
  const resultPath = path.join(evidencePath, `${outputBaseName}.result.json`);
  await rm(resultPath, { force: true });

  // A .mcp.json server stays "pending approval" in a workspace nobody trusted interactively, so the servers are
  // handed over explicitly. Never --strict-mcp-config for a builder: it would drop the claude.ai Docs connector.
  let mcpConfigPath: string | null = path.join(workspacePath, '.harness', 'mcp-servers.json');
  if (!isFile(mcpConfigPath)) mcpConfigPath = path.join(workspacePath, '.mcp.json');
  if (!isFile(mcpConfigPath)) mcpConfigPath = null;
  // Project permission rules are not honoured in an untrusted workspace under -p, so the allow list is passed too.
  const settings = await readJsonFile(path.join(workspacePath, '.claude', 'settings.json'));
  const mcpConfig = mcpConfigPath ? await readJsonFile(mcpConfigPath) : null;
  const allowedTools = collectAllowedTools(settings, mcpConfig);
  const buildResourcesPath = options.buildResourcesPath && existsSync(options.buildResourcesPath) ? path.resolve(options.buildResourcesPath) : null;

  const argumentList = builderArguments({
    model,
    effort,
    fallbackModel: options.fallbackModel === undefined ? 'sonnet' : options.fallbackModel,
    maxBudgetUsd,
    mcpConfigPath,
    allowedTools,
    buildResourcesPath,
    resumeSessionId: options.resumeSessionId,
    forkSession: options.forkSession,
  });
  let effectiveSessionId: string | null = sessionId;
  if (options.resumeSessionId) {
    // The CLI continues under the resumed id; --resume carries it, so --session-id would conflict.
    sessionId = options.resumeSessionId;
    effectiveSessionId = null;
  }

  const env: Record<string, string> = {
    MANAGEMENT_API_SECRET: ctx.managementApiSecret,
    MANAGEMENT_API_URL: `${psString(getPropertyValue(ctx.workspaceInfo, 'origins.primary'))}/kentico-api/management`,
  };
  if (ctx.dryRun) {
    env.CLAUDE_STUB_ROLE = 'builder';
    if (process.env.CLAUDE_STUB_MODE) env.CLAUDE_STUB_MODE = process.env.CLAUDE_STUB_MODE;
  }

  writeJournalEvent(ctx.runDir, 'wp-start', {
    stageId: options.stageId,
    workPackageId: options.workPackageId,
    data: { attempt, sessionId, model, effort, maxBudgetUsd },
  });
  ctx.log.info(`Builder ${options.stageId}/${options.workPackageId} attempt ${attempt} (${model}/${effort}, cap ${maxBudgetUsd} USD, timeout ${timeoutMinutes}m)`);

  const claude = { dryRun: ctx.dryRun, command: ctx.claudeCommand, warn: ctx.log.warn };
  const run = await invokeClaudeHeadless({
    ...claude,
    workspacePath,
    promptFile: options.promptFile,
    argumentList,
    timeoutMinutes,
    outputBaseName,
    evidencePath,
    sessionId: effectiveSessionId,
    outputFormat: 'stream-json',
    idleTimeoutMinutes,
    env,
    debugFile,
  });
  const outcomeInfo = await getClaudeRunOutcome(run, { maxBudgetUsd, warn: ctx.log.warn });
  const claudeResult = outcomeInfo.claudeResult;
  const reportedSessionId = psString(getClaudeProperty(claudeResult, 'session_id'));
  if (reportedSessionId) sessionId = reportedSessionId;
  const terminalStateClass = outcomeInfo.terminalStateClass;
  const outcome = terminalStateClass === 'completed' ? 'completed' : terminalStateClass;

  const bestPractice: BestPracticeUse & { review?: Record<string, unknown> } = await getBestPracticeUse(run.stdOutPath);
  if (outcome === 'completed' && !bestPractice.followed && !ctx.dryRun && sessionId) {
    // associationsite/councilsite 02: sessions edited views and services with no Docs MCP lookup or KentiCopilot skill loaded.
    const reviewPrompt = path.join(evidencePath, `${outputBaseName}.best-practice.md`);
    await writeFile(reviewPrompt, `${bestPracticeReviewPrompt(bestPractice)}\n`, 'utf8');
    ctx.log.info(`Builder ${options.stageId}/${options.workPackageId} attempt ${attempt}: no docs or skill use behind its code changes; resuming once for a best-practice review`);
    const review = await invokeClaudeHeadless({
      ...claude,
      workspacePath,
      promptFile: reviewPrompt,
      argumentList: reviewArguments(argumentList, sessionId),
      timeoutMinutes: Math.min(45, timeoutMinutes),
      outputBaseName: `${outputBaseName}-best-practice`,
      evidencePath,
      sessionId: null,
      outputFormat: 'stream-json',
      idleTimeoutMinutes,
      env,
    });
    const reviewOutcome = await getClaudeRunOutcome(review, { warn: ctx.log.warn });
    const reviewUse = await getBestPracticeUse(review.stdOutPath);
    bestPractice.review = {
      exitCode: review.exitCode,
      timedOut: review.timedOut,
      costUsd: psDouble(getClaudeProperty(reviewOutcome.claudeResult, 'total_cost_usd', 0)),
      docsMcpCalls: reviewUse.docsMcpCalls,
      pluginSkills: reviewUse.pluginSkills,
      resultText: getTruncatedText(getClaudeResultText(reviewOutcome.claudeResult), 2000),
    };
  }

  const transcriptFile = sessionId
    ? await copySessionTranscript(evidencePath, sessionId, { warn: transcriptWarning({ dryRun: ctx.dryRun, command: ctx.claudeCommand }, ctx.log.warn) })
    : null;
  const reviewCost = psDouble(getPropertyValue(bestPractice, 'review.costUsd', 0));
  const record: BuilderRecord = {
    stageId: options.stageId,
    workPackageId: options.workPackageId,
    attempt,
    workspacePath,
    sessionId,
    resumedSessionId: options.resumeSessionId ?? '',
    startedAtUtc: run.startedAtUtc.toISOString(),
    finishedAtUtc: run.finishedAtUtc.toISOString(),
    wallClockSeconds: run.wallClockSeconds,
    outcome,
    terminalStateClass,
    exitCode: run.exitCode,
    timedOut: run.timedOut,
    idleTimedOut: run.idleTimedOut,
    model,
    effort,
    claudeVersion: await builderClaudeVersion(ctx),
    numTurns: getClaudeProperty(claudeResult, 'num_turns'),
    totalCostUsd: psDouble(getClaudeProperty(claudeResult, 'total_cost_usd', 0)) + reviewCost,
    usage: getClaudeProperty(claudeResult, 'usage'),
    isError: psTruthy(getClaudeProperty(claudeResult, 'is_error', false)),
    terminalReason: getClaudeProperty(claudeResult, 'terminal_reason'),
    bestPractice,
    permissionDenials: outcomeInfo.permissionDenials,
    rateLimitEvents: run.rateLimitEventCount,
    rateLimitResetsAtUnix: run.rateLimitResetsAtUnix,
    ...(run.suspendedSeconds > 0 ? { suspendedSeconds: run.suspendedSeconds } : {}),
    resultText: getTruncatedText(getClaudeResultText(claudeResult), 2000),
    maxBudgetUsd,
    timeoutMinutes,
    idleTimeoutMinutes,
    promptFile: path.resolve(options.promptFile),
    stdoutFile: run.stdOutPath,
    stderrFile: run.stdErrPath,
    debugFile,
    transcriptFile,
    command: run.command,
    dryRun: ctx.dryRun,
  };
  await writeJsonFile(resultPath, record);

  if (outcomeInfo.permissionDenials.length > 0) {
    ctx.log.warn(`The session was denied ${outcomeInfo.permissionDenials.length} tool call(s): ${outcomeInfo.permissionDenials.slice(0, 5).join(' | ')}`);
  }
  writeJournalEvent(ctx.runDir, 'wp-end', {
    stageId: options.stageId,
    workPackageId: options.workPackageId,
    data: { attempt, outcome, terminalStateClass, sessionId, seconds: run.wallClockSeconds, costUsd: record.totalCostUsd, resultFile: resultPath },
  });
  ctx.log.info(`Builder ${options.stageId}/${options.workPackageId} attempt ${attempt} finished: ${outcome} in ${run.wallClockSeconds}s, ${record.totalCostUsd} USD, session ${sessionId}`);
  if (outcome !== 'completed') ctx.log.warn(`Work package ${options.workPackageId} did not complete (${terminalStateClass}). Evidence: ${evidencePath}`);
  return record;
}

/** The result record a builder left for one attempt, or null. */
export async function readBuilderRecord(evidencePath: string, workPackageId: string, attempt: number): Promise<BuilderRecord | null> {
  return (await readJsonFile(path.join(evidencePath, `builder-${workPackageId}-${attempt}.result.json`))) as BuilderRecord | null;
}
