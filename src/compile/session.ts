// One reasoning phase of compile (P3 design conventions, P4 spec writer, P5 stage delta) as a tool-less headless
// Claude session. Port of the POC's ingest/modules/session.psm1 (Kentico/xbyk-foundation-poc @ 2e335ae):
//
// - the session gets no tools (`--tools ""`), no MCP servers (`--strict-mcp-config` with an empty config), no
//   permission prompts, and a system prompt saying so; it runs in a folder outside any repository, so no CLAUDE.md,
//   settings or MCP configuration leaks into it;
// - model opus, effort high, a 100 USD cap, 60 minutes wall clock, 15 minutes idle, stream-json output;
// - an api-error, rate-limit or idle-timeout ending is resumed once ("reply now with the complete output");
// - an answer out of shape (no JSON object, not strict JSON after the trailing-comma repair, an empty markdown file),
//   or one the phase's validator rejects, is resumed once with the problem stated; a second failure ends the phase;
// - the record <label>.result.json lands beside the evidence in <run>/sessions/.
//
// Differences from the POC, on purpose: the runner is src/claude/runner.ts (stdout/stderr to files, never a pipe), and
// the backoff before a resume is injectable so tests do not wait.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import { getClaudeProperty, getClaudeResultText } from '../claude/result.ts';
import { getClaudeRunOutcome, invokeClaudeHeadless, isStubCommand, claudeCommand, type ClaudeCommandOptions } from '../claude/runner.ts';
import { newClaudeSessionId } from '../claude/session.ts';
import type { TerminalStateClass } from '../claude/classify.ts';

/** The POC's $script:noToolsSystemPrompt, verbatim. */
export const NO_TOOLS_SYSTEM_PROMPT = 'This session has no tools, no file system and no network access. Everything you need is already in the message; ' +
  'nothing it mentions can be opened or looked up, so work from the evidence given. Reply with the requested output only: ' +
  'no preamble, no commentary, no tool calls.';

export interface SessionSettings {
  model: string;
  effort: 'low' | 'medium' | 'high';
  maxBudgetUsd: number;
  timeoutMinutes: number;
  idleTimeoutMinutes: number;
}

/** Invoke-IngestSession's defaults; P3, P4 and P5 never override them in the POC. */
export const SESSION_DEFAULTS: SessionSettings = { model: 'opus', effort: 'high', maxBudgetUsd: 100, timeoutMinutes: 60, idleTimeoutMinutes: 15 };

export type AnswerKind = 'markdown' | 'json';

export class SessionFailed extends Error {}

/** Get-IngestSessionDirectory: <temp>/kfb-compile-sessions/<run folder name>, outside any repository. */
export function sessionWorkingDirectory(runDir: string): string {
  return path.join(tmpdir(), 'kfb-compile-sessions', path.basename(runDir));
}

/** The argument list every attempt starts from ($baseArguments). */
export function sessionArguments(mcpConfig: string, settings: SessionSettings = SESSION_DEFAULTS): string[] {
  return [
    '-p', '--model', settings.model, '--effort', settings.effort,
    '--tools', '',
    '--strict-mcp-config', '--mcp-config', mcpConfig,
    '--permission-prompts', 'none',
    '--append-system-prompt', NO_TOOLS_SYSTEM_PROMPT,
    '--max-budget-usd', String(settings.maxBudgetUsd),
  ];
}

/** Remove-TrailingComma: drops a comma that directly precedes a closing brace or bracket, outside string literals. */
export function removeTrailingComma(json: string): string {
  let out = '';
  let inString = false;
  let escaped = false;
  for (let index = 0; index < json.length; index++) {
    const character = json[index];
    if (inString) {
      out += character;
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === '"') inString = false;
      continue;
    }
    if (character === '"') {
      inString = true;
      out += character;
      continue;
    }
    if (character === ',') {
      let next = index + 1;
      while (next < json.length && /\s/.test(json[next])) next++;
      if (next < json.length && (json[next] === '}' || json[next] === ']')) continue;
    }
    out += character;
  }
  return out;
}

function isStrictJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/** ConvertFrom-SessionAnswer: strips a wrapping code fence and prose around the answer; validates a JSON answer. */
export function convertFromSessionAnswer(text: string, kind: AnswerKind): string {
  let body = text.trim();
  const fenced = /^```[a-zA-Z]*\s*\r?\n([\s\S]*)\r?\n```$/.exec(body);
  if (fenced) body = fenced[1].trim();
  if (kind === 'json') {
    const start = body.indexOf('{');
    const end = body.lastIndexOf('}');
    if (start < 0 || end <= start) throw new Error('The answer contains no JSON object.');
    body = body.slice(start, end + 1);
    if (!isStrictJson(body)) {
      const repaired = removeTrailingComma(body);
      if (!isStrictJson(repaired)) throw new Error('The answer is not strictly valid JSON.');
      body = repaired;
    }
  } else if (!body) {
    throw new Error('The answer is empty.');
  }
  return `${body}\n`;
}

/**
 * Get-SessionAnswerText: every assistant text block of a stream-json run, in order. A long answer is split over
 * several assistant messages when one hits the output limit, and the result record keeps only the last.
 */
export async function getSessionAnswerText(outputFile: string, claudeResult: unknown): Promise<string> {
  const parts: string[] = [];
  const raw = await readFile(outputFile, 'utf8').catch(() => '');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{') || !/"type"\s*:\s*"assistant"/.test(trimmed)) continue;
    let event: { message?: { content?: { type?: string; text?: string }[] } };
    try {
      event = JSON.parse(trimmed);
    } catch {
      continue;
    }
    for (const block of event.message?.content ?? []) if (block?.type === 'text') parts.push(String(block.text ?? ''));
  }
  return parts.length === 0 ? getClaudeResultText(claudeResult) : parts.join('');
}

export interface SessionRecord {
  label: string;
  sessionId: string;
  model: string;
  effort: string;
  terminalStateClass: TerminalStateClass;
  exitCode: number;
  wallClockSeconds: number;
  numTurns: number | null;
  totalCostUsd: number;
  answerChars: number;
  retried: boolean;
  resumedSessionId: string | null;
  promptFile: string;
  destination: string;
  stdoutFile: string;
  stderrFile: string;
  stub: boolean;
  continued?: boolean;
  continueStdoutFile?: string;
  retryTerminalStateClass?: TerminalStateClass;
  retryStdoutFile?: string;
  /** Check findings the final answer still has after the corrective resumes; empty when it passes. Never cached. */
  checkProblems?: string[];
}

export interface IngestSessionOptions {
  runDir: string;
  /** Rendered prompt, written to the session's stdin. */
  promptFile: string;
  /** Response file the phase consumes. */
  destination: string;
  kind: AnswerKind;
  /** Evidence base name, e.g. P4 or P5-03. */
  label: string;
  settings?: SessionSettings;
  /** Continue an earlier session instead of starting a new one; the prompt becomes its next message. */
  resumeSessionId?: string;
  /** Checks a well-formed answer; returns the problems to correct (none when it passes). Up to two corrective resumes. */
  validate?: (body: string) => Promise<string[]>;
  /** Which claude: the stub in a dry run, KFB_CLAUDE_COMMAND, or the CLI. */
  claude?: ClaudeCommandOptions;
  /** Waits before a resume after a service error; default real seconds, skipped on a stub. */
  backoff?: (seconds: number) => Promise<void>;
  /** Do not parse or write the answer (a dry run takes it from a sample): only run the session and record it. */
  recordOnly?: boolean;
  /** Where the session runs; default sessionWorkingDirectory(runDir). Must be outside any repository. */
  workingDirectory?: string;
  /** Variables for the child only (e.g. CLAUDE_STUB_MODE in tests). */
  env?: Record<string, string>;
}

/** Corrective resumes a session gets when its answer is out of shape or fails its checks. */
const MAX_CORRECTIONS = 2;

interface Attempt {
  terminalStateClass: TerminalStateClass;
  exitCode: number;
  wallClockSeconds: number;
  stdoutFile: string;
  stderrFile: string;
  claudeResult: unknown;
  text: string;
}

function costOf(result: unknown): number {
  const value = Number(String(getClaudeProperty(result, 'total_cost_usd', 0) ?? 0));
  return Number.isFinite(value) ? value : 0;
}

/** Invoke-IngestSession. Returns the session record; the answer is in options.destination (unless recordOnly). */
export async function invokeIngestSession(options: IngestSessionOptions): Promise<SessionRecord> {
  const settings = options.settings ?? SESSION_DEFAULTS;
  const evidencePath = path.join(options.runDir, 'sessions');
  await mkdir(evidencePath, { recursive: true });
  const workingDirectory = options.workingDirectory ?? sessionWorkingDirectory(options.runDir);
  await mkdir(workingDirectory, { recursive: true });
  const noServers = path.join(workingDirectory, 'mcp-none.json');
  await writeFile(noServers, '{ "mcpServers": {} }\n', 'utf8');
  const claude = options.claude ?? {};
  const stub = isStubCommand(claudeCommand(claude));
  const backoff = options.backoff ?? ((seconds: number) => (stub ? Promise.resolve() : sleep(seconds * 1000).then(() => undefined)));

  const baseArguments = sessionArguments(noServers, settings);
  const sessionId = options.resumeSessionId ?? newClaudeSessionId();

  const attempt = async (promptFile: string, argumentList: string[], outputBaseName: string, freshSessionId: string | null): Promise<Attempt> => {
    const run = await invokeClaudeHeadless({
      ...claude,
      ...(options.env ? { env: options.env } : {}),
      workspacePath: workingDirectory,
      promptFile,
      argumentList,
      timeoutMinutes: settings.timeoutMinutes,
      idleTimeoutMinutes: settings.idleTimeoutMinutes,
      outputBaseName,
      evidencePath,
      sessionId: freshSessionId,
      outputFormat: 'stream-json',
      debugFile: path.join(evidencePath, `${outputBaseName}.debug.log`),
      warn: () => {},
    });
    const outcome = await getClaudeRunOutcome(run, { maxBudgetUsd: settings.maxBudgetUsd, warn: () => {} });
    return {
      terminalStateClass: outcome.terminalStateClass,
      exitCode: run.exitCode,
      wallClockSeconds: run.wallClockSeconds,
      stdoutFile: run.stdOutPath,
      stderrFile: run.stdErrPath,
      claudeResult: outcome.claudeResult,
      text: await getSessionAnswerText(run.stdOutPath, outcome.claudeResult),
    };
  };

  const firstArguments = options.resumeSessionId ? [...baseArguments, '--resume', options.resumeSessionId] : baseArguments;
  let current = await attempt(options.promptFile, firstArguments, options.label, options.resumeSessionId ? null : sessionId);
  const numTurns = getClaudeProperty(current.claudeResult, 'num_turns', null);
  const record: SessionRecord = {
    label: options.label,
    sessionId,
    model: settings.model,
    effort: settings.effort,
    terminalStateClass: current.terminalStateClass,
    exitCode: current.exitCode,
    wallClockSeconds: current.wallClockSeconds,
    numTurns: numTurns === null ? null : Number(String(numTurns)),
    totalCostUsd: costOf(current.claudeResult),
    answerChars: current.text.length,
    retried: false,
    resumedSessionId: options.resumeSessionId ?? null,
    promptFile: options.promptFile,
    destination: options.destination,
    stdoutFile: current.stdoutFile,
    stderrFile: current.stderrFile,
    stub,
  };
  const recordPath = path.join(evidencePath, `${options.label}.result.json`);
  const save = () => writeFile(recordPath, `${JSON.stringify(record, null, 2)}\n`, 'utf8');
  await save();

  // A stalled stream is resumable too (koukovistas run 3: P2-verifier-02 went silent mid-answer).
  if (['api-error', 'rate-limit', 'idle-timeout'].includes(current.terminalStateClass)) {
    await backoff(current.terminalStateClass === 'rate-limit' ? 120 : 30);
    const continuePrompt = path.join(evidencePath, `${options.label}-continue.prompt.md`);
    await writeFile(continuePrompt, [
      'The previous request was interrupted by a service error before your answer arrived in full.',
      'Reply now with the complete output the earlier message asked for, and nothing else.',
    ].join('\n') + '\n', 'utf8');
    current = await attempt(continuePrompt, [...baseArguments, '--resume', sessionId], `${options.label}-continue`, null);
    record.continued = true;
    record.terminalStateClass = current.terminalStateClass;
    record.continueStdoutFile = current.stdoutFile;
    record.totalCostUsd += costOf(current.claudeResult);
    record.wallClockSeconds += current.wallClockSeconds;
    record.answerChars = current.text.length;
    await save();
  }
  if (current.terminalStateClass !== 'completed') {
    throw new SessionFailed(`Compile session ${options.label} ended as ${current.terminalStateClass}. Evidence: ${current.stdoutFile}`);
  }
  if (options.recordOnly) return record;

  let body: string | null = null;
  let shapeProblem: string | null = null;
  let checkProblems: string[] = [];
  try {
    body = convertFromSessionAnswer(current.text, options.kind);
    if (options.validate) checkProblems = (await options.validate(body)).filter(Boolean);
  } catch (error) {
    shapeProblem = (error as Error).message;
  }
  // Up to two corrective resumes. Each answer is checked again: a retry that still fails its checks is not passed on
  // as if it were good (a cached failing answer used to fail every later compile the same way).
  for (let round = 1; (shapeProblem || checkProblems.length > 0) && round <= MAX_CORRECTIONS; round++) {
    const expected = options.kind === 'json' ? 'one complete JSON object' : 'the complete markdown file';
    const opening = shapeProblem
      ? `Your previous reply was not the required output (${shapeProblem}).`
      : `Your previous reply fails these checks, which the run cannot continue past: ${checkProblems.join('; ')}. Correct them and keep everything else.`;
    const suffix = round === 1 ? 'retry' : `retry${round}`;
    const retryPrompt = path.join(evidencePath, `${options.label}-${suffix}.prompt.md`);
    await writeFile(retryPrompt, [
      opening,
      'You have no tools: nothing can be opened or looked up, and everything needed is in the earlier message.',
      `Reply now with ${expected} and nothing else - no preamble, no commentary, no tool calls.`,
    ].join('\n') + '\n', 'utf8');
    const retry = await attempt(retryPrompt, [...baseArguments, '--resume', sessionId], `${options.label}-${suffix}`, null);
    record.retried = true;
    record.retryTerminalStateClass = retry.terminalStateClass;
    record.retryStdoutFile = retry.stdoutFile;
    record.totalCostUsd += costOf(retry.claudeResult);
    record.wallClockSeconds += retry.wallClockSeconds;
    await save();
    if (retry.terminalStateClass !== 'completed') {
      throw new SessionFailed(`Compile session ${options.label} was resumed for its answer shape and ended as ${retry.terminalStateClass}. Evidence: ${retry.stdoutFile}`);
    }
    shapeProblem = null;
    checkProblems = [];
    try {
      body = convertFromSessionAnswer(retry.text, options.kind);
      if (options.validate) checkProblems = (await options.validate(body)).filter(Boolean);
    } catch (error) {
      shapeProblem = (error as Error).message;
    }
  }
  if (shapeProblem) {
    throw new SessionFailed(`Compile session ${options.label} answered out of shape after ${MAX_CORRECTIONS} corrections (${shapeProblem}). Evidence: ${evidencePath}`);
  }
  record.checkProblems = checkProblems;
  await mkdir(path.dirname(options.destination), { recursive: true });
  await writeFile(options.destination, body!, 'utf8');
  return record;
}
