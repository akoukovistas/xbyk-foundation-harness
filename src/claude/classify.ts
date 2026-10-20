// Classifies how a headless Claude Code run ended, so the pipeline can retry, stop or report diagnosably instead of
// recording a bare 'error'. Port of Get-TerminalStateClass and Get-RecordedTerminalState in the POC's
// scripts/modules/claude.psm1; every rule and its order are the POC's, including the runs that motivated them.
import { psArray, psCustomObjectString, psDouble, psEquals, psInt, psTruthy } from '../core/json.ts';
import { NET_WORD_END, NET_WORD_START, readTextFile } from '../core/text.ts';
import {
  getClaudeProperty,
  getClaudeResult,
  getClaudeResultText,
  getPermissionDenials,
  getRepeatedPermissionDenials,
  isFile,
  type ReadOptions,
} from './result.ts';

export type TerminalStateClass =
  | 'completed'
  | 'idle-timeout'
  | 'timeout'
  | 'budget-exhausted'
  | 'rate-limit'
  | 'context-overflow'
  | 'permission'
  | 'api-error'
  | 'unknown';

export interface TerminalStateInput {
  exitCode?: number;
  timedOut?: boolean;
  idleTimedOut?: boolean;
  /** The result record from getClaudeResult, when there is one. */
  claudeResult?: unknown;
  stdErrText?: string | null;
  /** Cost cap the run was given, to tell an exhausted budget from a plain error. */
  maxBudgetUsd?: number;
  /** rate_limit_event lines seen in the stream. */
  rateLimitEventCount?: number;
  /** getRepeatedPermissionDenials(...).length. */
  repeatedPermissionDenialCount?: number;
}

// Every -match in the POC is case-insensitive; 'u' is needed for the .NET word-boundary lookarounds.
const BUDGET =
  /budget (limit|cap|exceeded|exhausted)|budget_exhausted|max-budget-usd|spending limit|(hit|reached|exhausted|used up|spent|exceeded) (the |my |this |its )?(session'?s |work package'?s )?(usd |\$)?budget|usd budget|budget \(\$/iu;
const CONTEXT_OVERFLOW = /prompt is too long|context (window|length) (exceeded|overflow)|maximum context|too many tokens|exceeds the (maximum|context)/iu;
const RATE_LIMIT = new RegExp(`usage limit|rate[ _-]?limit|${NET_WORD_START}429${NET_WORD_END}|overloaded|quota`, 'iu');
const PERMISSION =
  /permission (denied|prompt|required)|denied by the permission|no approval surface|requires approval|not allowed to use|permission_denied|nothing in this work package could actually be executed/iu;
const EXECUTED_NOTHING = /nothing in this work package could actually be executed/iu;
const API_ERROR = new RegExp(
  `api[ _-]?error|internal server error|${NET_WORD_START}50[234]${NET_WORD_END}|connection (error|refused|reset)|fetch failed|ECONNRESET|socket hang up`,
  'iu',
);

/** Get-TerminalStateClass. */
export function getTerminalStateClass(input: TerminalStateInput = {}): TerminalStateClass {
  let exitCode = input.exitCode ?? 0;
  const claudeResult = input.claudeResult ?? null;
  const stdErrText = input.stdErrText ?? '';
  const maxBudgetUsd = input.maxBudgetUsd ?? 0;

  // terminal_reason is the CLI's own verdict and outranks any text matching.
  const terminalReason = psCustomObjectString(getClaudeProperty(claudeResult, 'terminal_reason'));
  if (input.idleTimedOut) {
    // A session that wrote a clean result and then sat on a background task it was waiting for (eventsite 02.3:
    // "a background poller will notify me") finished its work; the watchdog only ended a lingering process.
    // A missing is_error counts as an error here, unlike below. The wall-clock flag is not looked at again.
    const answeredCleanly = psEquals(terminalReason, 'completed') && !psTruthy(getClaudeProperty(claudeResult, 'is_error', true));
    if (!answeredCleanly) return 'idle-timeout';
    exitCode = 0;
  } else if (input.timedOut) return 'timeout';

  // switch -Regex: case-insensitive, first match wins; .NET '$' also matches before a final '\n'.
  if (/^budget_exhausted(?=\n?$)/i.test(terminalReason)) return 'budget-exhausted';
  if (/^(rate_limit|usage_limit)/i.test(terminalReason)) return 'rate-limit';
  if (/^context/i.test(terminalReason)) return 'context-overflow';
  if (/^permission/i.test(terminalReason)) return 'permission';

  const resultText = getClaudeResultText(claudeResult);
  const subtype = psCustomObjectString(getClaudeProperty(claudeResult, 'subtype'));
  const isError = psTruthy(getClaudeProperty(claudeResult, 'is_error', false));
  const totalCost = psDouble(getClaudeProperty(claudeResult, 'total_cost_usd', 0));
  const haystack = [subtype, resultText, stdErrText].join('\n');
  // A clean answer about search or maps legitimately says "503" or "connection error"; only a failed run's text is evidence of one.
  const completedCleanly = psEquals(terminalReason, 'completed') && !isError && exitCode === 0;
  const infrastructureHaystack = completedCleanly ? [subtype, stdErrText].join('\n') : haystack;
  // A clean answer may discuss budgets ("a mirror budget cap is a pipeline failure", agencysite P2-verifier-02 at 1.20 of 100 USD).
  const spentNearCap = maxBudgetUsd <= 0 || totalCost >= 0.9 * maxBudgetUsd;
  const budgetHaystack = completedCleanly && !spentNearCap ? infrastructureHaystack : haystack;

  if (BUDGET.test(budgetHaystack)) return 'budget-exhausted';
  if (maxBudgetUsd > 0 && totalCost >= maxBudgetUsd && (isError || exitCode !== 0)) return 'budget-exhausted';
  if (CONTEXT_OVERFLOW.test(infrastructureHaystack)) return 'context-overflow';
  if ((input.rateLimitEventCount ?? 0) > 0 && (isError || exitCode !== 0)) return 'rate-limit';
  if (RATE_LIMIT.test(infrastructureHaystack)) return 'rate-limit';

  const readsAsBlocked = PERMISSION.test(haystack);
  // A long clean session that honestly reports a few refusals it worked around was not blocked (koukovistas 02.2:
  // 7 denials in 435 turns, "denied by the permission rules; I used small node scripts instead").
  const turnCount = psInt(getClaudeProperty(claudeResult, 'num_turns', 0));
  const denialCount = psArray(getClaudeProperty(claudeResult, 'permission_denials', [])).length;
  const workedAround = completedCleanly && turnCount > 0 && denialCount * 10 < turnCount;
  // A session the CLI closed as completed, with a result that reads as done, kept working around its denials.
  if ((input.repeatedPermissionDenialCount ?? 0) > 0 && !workedAround && (readsAsBlocked || !completedCleanly)) return 'permission';
  // A clean completion may honestly report a refused command it worked around ("refused because this session can't
  // approve permission prompts ... I used Grep instead"); only a run that did not finish, or says it executed nothing, is blocked.
  const executedNothing = EXECUTED_NOTHING.test(haystack);
  if (executedNothing || (readsAsBlocked && !completedCleanly)) return 'permission';
  if (API_ERROR.test(infrastructureHaystack)) return 'api-error';
  if (exitCode === 0 && !isError && psTruthy(claudeResult)) return 'completed';
  return 'unknown';
}

/**
 * Get-RecordedTerminalState: classifies an earlier builder session again from its result record (a builder-*.result
 * .json) and kept stdout/stderr, so a resume judges it by the current rules rather than by the label an older
 * classifier gave it. Null when the evidence is gone. A result file that is not JSON throws, as in the POC.
 */
export async function getRecordedTerminalState(resultFile: string, options: ReadOptions = {}): Promise<TerminalStateClass | null> {
  if (!isFile(resultFile)) return null;
  const record: unknown = JSON.parse(await readTextFile(resultFile));
  const stdout = psCustomObjectString(getClaudeProperty(record, 'stdoutFile'));
  if (!stdout || !isFile(stdout)) return null;
  const claudeResult = await getClaudeResult(stdout, 'stream-json', options);
  if (claudeResult === null) return null;
  const stderr = psCustomObjectString(getClaudeProperty(record, 'stderrFile'));
  const stdErrText = stderr && isFile(stderr) ? await readTextFile(stderr) : '';
  const repeated = getRepeatedPermissionDenials(getPermissionDenials(claudeResult));
  return getTerminalStateClass({
    exitCode: psInt(getClaudeProperty(record, 'exitCode', 0)),
    timedOut: psTruthy(getClaudeProperty(record, 'timedOut', false)),
    idleTimedOut: psTruthy(getClaudeProperty(record, 'idleTimedOut', false)),
    claudeResult,
    stdErrText,
    maxBudgetUsd: psDouble(getClaudeProperty(record, 'maxBudgetUsd', 0)),
    rateLimitEventCount: psInt(getClaudeProperty(record, 'rateLimitEvents', 0)),
    repeatedPermissionDenialCount: repeated.length,
  });
}
