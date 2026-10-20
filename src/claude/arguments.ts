// The Claude CLI argument lists the POC's stage scripts build: scripts/Invoke-StageBuilder.ps1 (a work package, its
// best-practice review) and scripts/Invoke-StageJudge.ps1 (a judge, its retry). Order and values are the POC's; the
// runner (runner.ts, Invoke-ClaudeHeadless) appends --output-format, --verbose, --session-id and --debug-file.
import { dotnetDouble, getPropertyValue, isPlainObject, psArray, psEquals, psIn, psString, psTruthy } from '../core/json.ts';

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

// Tools a builder may always use, added after the workspace's own list (Invoke-StageBuilder.ps1).
const ALWAYS_ALLOWED = ['mcp__claude_ai_Kentico_Docs_MCP', 'mcp__playwright'];

const RUNTIME_JUDGE_TOOLS =
  'mcp__playwright__browser_navigate,mcp__playwright__browser_snapshot,mcp__playwright__browser_evaluate,mcp__playwright__browser_take_screenshot,mcp__playwright__browser_click,Read,Glob,Grep';
const STATIC_JUDGE_TOOLS = 'Read,Glob,Grep,Bash(dotnet build:*)';

/** `[string] $MaxBudgetUsd` of the scripts' [double] parameter. */
function budgetText(maxBudgetUsd: number): string {
  return dotnetDouble(maxBudgetUsd, 'G');
}

/**
 * The --allowedTools list of a builder. Project permission rules are not honoured in a workspace nobody trusted
 * interactively, so the workspace's .claude/settings.json allow list is forwarded, then every server of the MCP config
 * as `mcp__<name>`, then the Docs MCP connector and Playwright. Duplicates are dropped without regard to case
 * (-notin). Both inputs are JSON as Read-JsonFile reads it; null when the file does not exist.
 */
export function collectAllowedTools(settings: unknown, mcpConfig: unknown): string[] {
  const allowed: string[] = [];
  for (const rule of psArray(getPropertyValue(settings, 'permissions.allow', []))) {
    if (psTruthy(rule) && !psIn(rule, allowed)) allowed.push(psString(rule));
  }
  const servers = getPropertyValue(mcpConfig, 'mcpServers', null);
  const serverNames = servers instanceof Map ? [...servers.keys()].map(String) : isPlainObject(servers) ? Object.keys(servers) : [];
  for (const server of serverNames) {
    if (!psIn(`mcp__${server}`, allowed)) allowed.push(`mcp__${server}`);
  }
  for (const server of ALWAYS_ALLOWED) {
    if (!psIn(server, allowed)) allowed.push(server);
  }
  return allowed;
}

export interface BuilderArgumentOptions {
  model?: string;
  effort?: Effort;
  /** Default 'sonnet'; null or '' passes none. */
  fallbackModel?: string | null;
  /** 0 = no cap (not passed). */
  maxBudgetUsd?: number;
  /** .harness/mcp-servers.json, else .mcp.json, when one exists. Never --strict-mcp-config for a builder. */
  mcpConfigPath?: string | null;
  allowedTools?: readonly string[];
  /** Full path of the stage inputs, exposed through --add-dir, when they exist. */
  buildResourcesPath?: string | null;
  /** Resume this session (a fix attempt or a rate-limit retry). The runner then gets no session id: --resume carries it. */
  resumeSessionId?: string | null;
  /** Start a copy of resumeSessionId rather than continuing it. */
  forkSession?: boolean;
}

/** A work package's arguments (Invoke-StageBuilder.ps1). */
export function builderArguments(options: BuilderArgumentOptions = {}): string[] {
  const args = ['-p', '--include-partial-messages', '--model', options.model ?? 'opus', '--effort', options.effort ?? 'high'];
  // acceptEdits, not auto: under auto with --permission-prompts none a plain Write is silently denied.
  args.push('--permission-mode', 'acceptEdits', '--permission-prompts', 'none');
  args.push('--autocompact', 'auto');
  const fallbackModel = options.fallbackModel === undefined ? 'sonnet' : options.fallbackModel;
  if (fallbackModel) args.push('--fallback-model', fallbackModel);
  const maxBudgetUsd = options.maxBudgetUsd ?? 0;
  if (maxBudgetUsd > 0) args.push('--max-budget-usd', budgetText(maxBudgetUsd));
  if (options.mcpConfigPath) args.push('--mcp-config', options.mcpConfigPath);
  const allowedTools = options.allowedTools ?? [];
  if (allowedTools.length > 0) args.push('--allowedTools', ...allowedTools);
  if (options.buildResourcesPath) args.push('--add-dir', options.buildResourcesPath);
  if (options.resumeSessionId) {
    args.push('--resume', options.resumeSessionId);
    if (options.forkSession) args.push('--fork-session');
  }
  return args;
}

/**
 * The best-practice review of a finished work package: its arguments without --resume <id> and --fork-session, then
 * `--resume <sessionId>` to continue the session that wrote the code.
 */
export function reviewArguments(argumentList: readonly string[], sessionId: string): string[] {
  const args: string[] = [];
  for (let index = 0; index < argumentList.length; index++) {
    if (psEquals(argumentList[index], '--resume')) {
      index++;
      continue;
    }
    if (psEquals(argumentList[index], '--fork-session')) continue;
    args.push(argumentList[index]);
  }
  args.push('--resume', sessionId);
  return args;
}

export interface JudgeArgumentOptions {
  kind: 'static' | 'runtime';
  /** The verdict JSON schema, passed verbatim as --json-schema (it spans lines). */
  verdictSchema: string;
  model?: string;
  effort?: Effort;
  /** Default 8, the script's default; 0 = no cap. */
  maxBudgetUsd?: number;
  /** Runtime judge only: a Playwright MCP config, when the machine has no connected Playwright server. */
  playwrightConfigPath?: string | null;
}

/**
 * A judge's arguments (Invoke-StageJudge.ps1). The static judge is sandboxed: no project CLAUDE.md, skills or MCP,
 * read-only tools plus a build. The runtime judge needs the Playwright MCP, so its tool list keeps it read-only.
 */
export function judgeArguments(options: JudgeArgumentOptions): string[] {
  const args = ['-p', '--model', options.model ?? 'opus', '--effort', options.effort ?? 'medium', '--permission-prompts', 'none'];
  args.push('--json-schema', options.verdictSchema);
  const maxBudgetUsd = options.maxBudgetUsd ?? 8;
  if (maxBudgetUsd > 0) args.push('--max-budget-usd', budgetText(maxBudgetUsd));
  if (options.kind === 'runtime') {
    args.push('--permission-mode', 'default');
    args.push('--allowedTools', RUNTIME_JUDGE_TOOLS);
    if (options.playwrightConfigPath) args.push('--mcp-config', options.playwrightConfigPath);
  } else {
    args.push('--permission-mode', 'default', '--safe-mode', '--strict-mcp-config');
    args.push('--allowedTools', STATIC_JUDGE_TOOLS);
  }
  return args;
}

/** The judge's one retry in the same session, after a reply that was not valid JSON or did not grade every id. */
export function judgeRetryArguments(options: Pick<JudgeArgumentOptions, 'model' | 'effort' | 'verdictSchema'>, sessionId: string): string[] {
  return [
    '-p', '--model', options.model ?? 'opus', '--effort', options.effort ?? 'medium', '--permission-prompts', 'none',
    '--json-schema', options.verdictSchema, '--resume', sessionId,
  ];
}
