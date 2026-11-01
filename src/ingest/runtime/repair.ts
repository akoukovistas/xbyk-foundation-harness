// The repair session: what the deterministic remedies could not fix, a headless Claude session fixes inside the
// working copy, under narrow rules. Its job is to make the source build and start here for inspection - never to
// improve it - so it may replace an unreachable dependency with a stub that does nothing, and may not touch what a
// visitor sees: markup, styles, scripts, content. Each session is capped by budget and time and works only with file
// tools and `dotnet build`. A dry run uses the stub CLI (it changes nothing, so the build still fails, honestly).
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';

import { builderArguments } from '../../claude/arguments.ts';
import { getClaudeRunOutcome, invokeClaudeHeadless, type ClaudeCommandOptions } from '../../claude/runner.ts';
import { getPropertyValue } from '../../core/json.ts';
import type { DotnetError } from './dotnet.ts';

export interface RepairOptions {
  dir: string;
  webProject: string;
  errors: readonly DotnetError[];
  /** What the deterministic steps already changed, so the session does not undo it. */
  changes: readonly string[];
  logDir: string;
  attempt: number;
  claude?: ClaudeCommandOptions;
  model?: string;
  maxBudgetUsd?: number;
  timeoutMinutes?: number;
}

export interface RepairResult {
  sessionId: string;
  exitCode: number;
  costUsd: number;
  summary: string;
  terminalState: string;
}

export function repairPrompt(options: Pick<RepairOptions, 'webProject' | 'errors' | 'changes'>): string {
  const errors = options.errors.slice(0, 60).map((e) => `- ${e.code} ${e.file ? `${e.file}${e.line ? `:${e.line}` : ''}` : e.project ?? ''}: ${e.message}`);
  return [
    '# Make an existing site build here, for inspection only',
    '',
    `This folder is a working copy of an existing website's source, made so its pages can be rendered locally and read. \`dotnet build ${options.webProject}\` fails. Make it pass with the smallest changes that keep the site's pages rendering as they do in production.`,
    '',
    '## Remaining build errors',
    '',
    ...errors,
    ...(options.errors.length > 60 ? [`- ... and ${options.errors.length - 60} more`] : []),
    '',
    '## Already changed (keep these)',
    '',
    ...(options.changes.length > 0 ? options.changes.map((c) => `- ${c}`) : ['- nothing yet']),
    '',
    '## Rules',
    '',
    '1. The cause is almost always a package or service this machine cannot reach (a private NuGet feed, a vendor SDK). Replace the missing API with a stub in `_IngestStubs/` inside the project that needs it: the same namespace, types and members the code calls, with bodies that return safe defaults (empty strings, false, empty lists, no-ops). A stub never calls the network, never throws, never stores anything.',
    '2. Take a project or a DI registration out only when the site uses it purely for a back-office integration (CRM sync, analytics push) and no page renders through it. Say so in a comment on the line you change.',
    "3. Never change what a visitor sees: Razor views, layouts, CSS/SCSS, JavaScript, images, and the content in the database. Never 'fix' the site's own logic.",
    '4. Never write a real credential, key or connection string anywhere. Configuration that needs a value gets an obviously local placeholder.',
    `5. Work only inside this folder. Build as often as you need with exactly \`dotnet build ${options.webProject}\` - no pipes, redirects, \`cd\` or other commands around it (anything else is refused) - and read the errors from its output. Do not run the site.`,
    '6. Finish when the build passes. Your final message lists every file you changed and why, one line each.',
    '',
  ].join('\n');
}

const ALLOWED_TOOLS = ['Read', 'Edit', 'Write', 'Glob', 'Grep', 'Bash(dotnet build:*)', 'Bash(dotnet restore:*)', 'PowerShell(dotnet build:*)', 'PowerShell(dotnet restore:*)'];

export async function runRepairSession(options: RepairOptions): Promise<RepairResult> {
  const sessionId = randomUUID();
  const base = `repair-${options.attempt}`;
  const promptFile = path.join(options.logDir, `${base}.prompt.md`);
  await writeFile(promptFile, repairPrompt(options), 'utf8');
  const maxBudgetUsd = options.maxBudgetUsd ?? 10;
  const run = await invokeClaudeHeadless({
    ...options.claude,
    workspacePath: options.dir,
    promptFile,
    argumentList: builderArguments({ model: options.model ?? 'sonnet', effort: 'medium', fallbackModel: null, maxBudgetUsd, allowedTools: ALLOWED_TOOLS }),
    timeoutMinutes: options.timeoutMinutes ?? 30,
    outputBaseName: base,
    evidencePath: options.logDir,
    sessionId,
    outputFormat: 'stream-json',
    idleTimeoutMinutes: 10,
    env: { CLAUDE_STUB_COST: '0' },
  });
  const outcome = await getClaudeRunOutcome(run, { maxBudgetUsd });
  const result = outcome.claudeResult;
  return {
    sessionId,
    exitCode: run.exitCode,
    costUsd: Number(getPropertyValue(result, 'total_cost_usd', 0)) || 0,
    summary: String(getPropertyValue(result, 'result', '') ?? ''),
    terminalState: String(outcome.terminalStateClass),
  };
}
