// kfb doctor: is this machine ready to prepare and build a foundation project (plan section 8, "Doctor checks")?
//
// It runs the build's own preflight (src/pipeline/environment.ts testEnvironment, warn-only, never a dry run) and adds
// what a partner's machine needs beyond it: Windows LongPathsEnabled, the kentico-web-development plugin installed and
// enabled, the Playwright MCP, @kentico/management-api-mcp resolvable on npm, and with --probe a tiny headless session
// that shows whether the Kentico Docs search tool is visible and authorised to a headless `claude -p` (connector
// visibility to headless sessions is not something `claude mcp list` can tell).
//
// --fix only performs safe, idempotent installs: the KentiCopilot marketplace and plugin (claude plugin marketplace add,
// install, enable), the Docs and Playwright MCP servers at user scope (claude mcp add), and the design comparer's
// Playwright and Chromium (npm ci, playwright install chromium). It never touches secrets, the registry, git config or
// the licence. MCP servers and plugins load only when a Claude Code session starts, so a fix that changed them ends
// with restartRequired: true and "restart Claude Code now"; the POC's Install-Prerequisite.ps1 said the same.
//
// Output contract (agents parse it; keep it stable, see DOCTOR_USAGE):
//   { schemaVersion: 1, kind: 'kfb-doctor', exitCode, error, checks: [{ id, status: ok|warning|blocker|skipped, message, fix }], restartRequired, ready,
//     fixesApplied: [{ id, command, exitCode, ok, restart }], message }
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

import { getClaudeProperty } from '../claude/result.ts';
import { claudeCommand, invokeClaudeHeadless, isStubCommand, type ClaudeCommandOptions } from '../claude/runner.ts';
import { runNative } from '../core/proc.ts';
import { REPO_ROOT } from '../packs/loader.ts';
import { testEnvironment, type EnvironmentRecord, type Preflight } from '../pipeline/environment.ts';
import { resolveLatestXperienceVersion } from '../workspace/xperience.ts';
import { defaultWorkspaceRoot } from '../pipeline/run.ts';
import { findExecutable, getEnvValue } from '../platform/exe.ts';
import { redactedSqlServer } from '../platform/sql/target.ts';

export type DoctorStatus = 'ok' | 'warning' | 'blocker' | 'skipped';

export interface DoctorCheck {
  id: string;
  status: DoctorStatus;
  message: string;
  /** What to do about it (a command or an instruction); null when nothing is needed. */
  fix: string | null;
}

export interface DoctorFix {
  /** The check it addresses. */
  id: string;
  command: string;
  exitCode: number | null;
  ok: boolean;
  /** Whether it changed MCP servers or plugins (a Claude Code restart is needed to load them). */
  restart: boolean;
}

export interface DoctorReport {
  schemaVersion: 1;
  checks: DoctorCheck[];
  restartRequired: boolean;
  /** No check is a blocker. */
  ready: boolean;
  fixesApplied: DoctorFix[];
  message: string;
}

export const KENTICO_PLUGIN = 'kentico-web-development@xperience-by-kentico-kenticopilot';
export const KENTICO_MARKETPLACE = 'xperience-by-kentico-kenticopilot';
export const KENTICO_MARKETPLACE_REPO = 'Kentico/xperience-by-kentico-kenticopilot';
export const DOCS_MCP_URL = 'https://docs.kentico.com/mcp';
export const MANAGEMENT_MCP_PACKAGE = '@kentico/management-api-mcp';
export const RESTART_MESSAGE = 'Restart Claude Code now: MCP servers and plugins load only when a session starts, so this session does not see what --fix changed. Run kfb doctor again after the restart.';

/** Every check id, in report order. A check that could not run is reported as skipped, never left out. */
export const DOCTOR_CHECK_IDS = [
  'node', 'npm', 'git', 'git-longpaths', 'windows-longpaths', 'dotnet-sdk', 'aspnet-runtime', 'xperience-templates', 'sql',
  'license', 'disk', 'claude-code', 'kentico-plugin-installed', 'kentico-plugin-enabled', 'docs-mcp', 'docs-mcp-probe',
  'playwright-mcp', 'management-api-mcp', 'feedback-mcp', 'mcp-servers', 'design-comparer', 'playwright-chromium',
] as const;

/** testEnvironment's check names -> doctor ids. */
const PREFLIGHT_IDS: Record<string, string> = {
  'dotnet SDK': 'dotnet-sdk',
  'ASP.NET Core runtime': 'aspnet-runtime',
  'Kentico.Xperience.Templates': 'xperience-templates',
  'SQL LocalDB': 'sql',
  'SQL Server': 'sql',
  'Node.js': 'node',
  npm: 'npm',
  git: 'git',
  'git core.longpaths': 'git-longpaths',
  'Claude Code': 'claude-code',
  'Kentico Docs MCP': 'docs-mcp',
  'Kentico feedback MCP': 'feedback-mcp',
  'MCP servers connected': 'mcp-servers',
  'Design comparer (Playwright)': 'design-comparer',
  'Playwright Chromium': 'playwright-chromium',
  'Xperience license': 'license',
  'Free disk': 'disk',
};

/** Checks that depend on a working Claude Code CLI. */
const CLAUDE_DEPENDENT = new Set(['docs-mcp', 'docs-mcp-probe', 'playwright-mcp', 'feedback-mcp', 'mcp-servers']);

export interface ProbeResult {
  status: DoctorStatus;
  message: string;
  /** The Docs search tool was in the session's tool list. */
  visible: boolean;
  /** The session called it. */
  called: boolean;
  /** The call returned a result that is not an error. */
  authorised: boolean;
  costUsd: number;
  evidence: string | null;
}

export interface DoctorOptions {
  fix?: boolean;
  probe?: boolean;
  licenseFile?: string | null;
  sqlServer?: string;
  /** The version builds will use; default the latest stable release on NuGet (what kfb build takes). */
  xperienceVersion?: string;
  /** Finds the latest stable Xperience version; tests pass a fixed one. */
  resolveXperienceVersion?: () => Promise<string>;
  workspaceRoot?: string;
  /** Where project-scoped Claude settings are read (.claude/settings.json, settings.local.json); default cwd. */
  projectDir?: string;
  /** ~/.claude; default CLAUDE_CONFIG_DIR, else <home>/.claude. */
  claudeConfigDir?: string;
  /** Harness root holding vendor/design-validation; default this repository. */
  harnessRoot?: string;
  /** Environment read for CI, HOME, CLAUDE_CONFIG_DIR and KFB_CLAUDE_COMMAND; default process.env. */
  env?: Record<string, string | undefined>;
  /** Replaces testEnvironment (tests). */
  preflight?: Preflight;
  /** Replaces the headless probe session (tests). */
  probeSession?: (docsServers: string[]) => Promise<ProbeResult>;
  log?: (line: string) => void;
}

interface Context {
  options: DoctorOptions;
  env: Record<string, string | undefined>;
  configDir: string;
  projectDir: string;
  harnessRoot: string;
  claude: string[];
  /** CI never runs the real claude CLI (runner.ts assertClaudeAllowed). */
  claudeBlocked: boolean;
  log: (line: string) => void;
}

// ----------------------------------------------------------------------------------------------- helpers ---

function readJsonQuiet<T>(file: string): T | undefined {
  try {
    return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) as T) : undefined;
  } catch {
    return undefined;
  }
}

async function capture(command: readonly string[], cwd = tmpdir()): Promise<{ exitCode: number; stdout: string; stderr: string } | null> {
  if (!findExecutable(command[0])) return null;
  const logFile = path.join(tmpdir(), `kfb-doctor-${randomUUID()}.log`);
  try {
    return await runNative(command[0], command.slice(1), { cwd, logFile, timeoutMs: 180_000 });
  } catch {
    return null;
  } finally {
    await rm(logFile, { force: true });
  }
}

const quote = (args: readonly string[]) => args.map((a) => (/[\s"]/.test(a) || a === '' ? `"${a.replace(/"/g, '\\"')}"` : a)).join(' ');

function samePath(a: string, b: string): boolean {
  const norm = (p: string) => path.resolve(p).replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? norm(a).toLowerCase() === norm(b).toLowerCase() : norm(a) === norm(b);
}

// ------------------------------------------------------------------------------------------- the checks ---

/** installed_plugins.json: v2 maps a plugin to install records (scope user, or project/local with a projectPath). */
export function pluginInstalled(configDir: string, projectDir: string, plugin = KENTICO_PLUGIN): { installed: boolean; detail: string } {
  const file = path.join(configDir, 'plugins', 'installed_plugins.json');
  const data = readJsonQuiet<{ plugins?: Record<string, unknown> }>(file);
  if (!data) return { installed: false, detail: `${file} is missing or unreadable` };
  const entry = data.plugins?.[plugin];
  const records = (Array.isArray(entry) ? entry : entry ? [entry] : []) as { scope?: string; projectPath?: string; version?: string }[];
  const usable = records.find((r) => !r.scope || r.scope === 'user' || (r.projectPath !== undefined && samePath(r.projectPath, projectDir)));
  if (usable) return { installed: true, detail: `${plugin} ${usable.version ?? ''} (${usable.scope ?? 'user'} scope)`.replace(/\s+\(/, ' (') };
  if (records.length > 0) return { installed: false, detail: `${plugin} is installed only for other projects (${records.map((r) => r.projectPath ?? r.scope).join(', ')})` };
  return { installed: false, detail: `${plugin} is not in ${file}` };
}

/** enabledPlugins, with Claude Code's precedence: project local settings, then project settings, then user settings. */
export function pluginEnabled(configDir: string, projectDir: string, plugin = KENTICO_PLUGIN): { enabled: boolean; detail: string } {
  const files = [
    path.join(projectDir, '.claude', 'settings.local.json'),
    path.join(projectDir, '.claude', 'settings.json'),
    path.join(configDir, 'settings.json'),
  ];
  for (const file of files) {
    const value = readJsonQuiet<{ enabledPlugins?: Record<string, unknown> }>(file)?.enabledPlugins?.[plugin];
    if (value === undefined) continue;
    return value === true ? { enabled: true, detail: `enabled in ${file}` } : { enabled: false, detail: `disabled in ${file}` };
  }
  return { enabled: false, detail: `enabledPlugins has no entry for ${plugin} (${files.join(', ')})` };
}

function marketplaceKnown(configDir: string): boolean {
  const known = readJsonQuiet<Record<string, unknown>>(path.join(configDir, 'plugins', 'known_marketplaces.json'));
  return Boolean(known && KENTICO_MARKETPLACE in known);
}

async function windowsLongPaths(): Promise<DoctorCheck> {
  const fix = "As administrator: New-ItemProperty -Path 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\FileSystem' -Name LongPathsEnabled -Value 1 -PropertyType DWORD -Force (then sign out and in)";
  if (process.platform !== 'win32') return { id: 'windows-longpaths', status: 'skipped', message: 'not Windows', fix: null };
  const result = await capture(['reg', 'query', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\FileSystem', '/v', 'LongPathsEnabled']);
  if (!result) return { id: 'windows-longpaths', status: 'warning', message: 'reg.exe could not be run, so LongPathsEnabled was not read', fix };
  const value = /LongPathsEnabled\s+REG_DWORD\s+0x([0-9a-f]+)/i.exec(result.stdout)?.[1];
  if (value !== undefined && parseInt(value, 16) === 1) return { id: 'windows-longpaths', status: 'ok', message: 'LongPathsEnabled is 1', fix: null };
  return {
    id: 'windows-longpaths', status: 'warning',
    message: `LongPathsEnabled is ${value === undefined ? 'not set' : `0x${value}`}: tools that are not long-path aware fail on Xperience paths over 260 characters (keep workspaces short, C:\\xbyk-builds)`,
    fix,
  };
}

async function managementMcp(): Promise<DoctorCheck> {
  const id = 'management-api-mcp';
  const fix = `npm view ${MANAGEMENT_MCP_PACKAGE} version must answer (the workspace's .mcp.json runs npx ${MANAGEMENT_MCP_PACKAGE}@latest): check the npm registry and proxy settings`;
  const result = await capture(['npm', 'view', MANAGEMENT_MCP_PACKAGE, 'version']);
  if (!result) return { id, status: 'blocker', message: 'npm is not on PATH', fix: 'Install Node.js (npm ships with it).' };
  const version = result.stdout.trim().split(/\r?\n/).pop()?.trim() ?? '';
  if (result.exitCode === 0 && /^\d+\.\d+/.test(version)) return { id, status: 'ok', message: `${MANAGEMENT_MCP_PACKAGE} ${version}`, fix: null };
  const why = `${result.stderr} ${result.stdout}`.trim().split(/\r?\n/).slice(-2).join(' ').slice(0, 300);
  return { id, status: 'blocker', message: `${MANAGEMENT_MCP_PACKAGE} does not resolve (npm view exited ${result.exitCode}${why ? `: ${why}` : ''}); builders lose the Management MCP`, fix };
}

function playwrightMcp(servers: Record<string, string>): DoctorCheck {
  const id = 'playwright-mcp';
  const names = Object.keys(servers).filter((name) => /playwright/i.test(name));
  const connected = names.filter((name) => servers[name] === 'connected');
  if (connected.length > 0) return { id, status: 'ok', message: connected.join(', '), fix: null };
  if (names.length > 0) {
    return { id, status: 'warning', message: `${names.join(', ')} registered but ${names.map((n) => servers[n]).join(', ')}; the runtime judge then starts its own Playwright MCP per run`, fix: 'claude mcp list shows why; npx @playwright/mcp@latest must start' };
  }
  return { id, status: 'warning', message: 'no Playwright MCP is registered; the runtime judge then starts its own per run', fix: 'claude mcp add --scope user playwright -- npx @playwright/mcp@latest' };
}

function docsServers(servers: Record<string, string>): string[] {
  return Object.keys(servers).filter((name) => /kentico.*docs|docs.*kentico/i.test(name));
}

function claudeVersionOk(record: EnvironmentRecord): boolean {
  return record.checks.some((c) => c.name === 'Claude Code' && c.status === 'ok');
}

async function collect(ctx: Context): Promise<{ checks: DoctorCheck[]; servers: Record<string, string>; docs: string[]; claudeOk: boolean }> {
  const { options } = ctx;
  const sqlServer = options.sqlServer ?? '(localdb)\\MSSQLLocalDB';
  const preflight = options.preflight ?? testEnvironment;
  const record = await preflight({
    licenseFile: options.licenseFile ?? getEnvValue(ctx.env, 'XBYK_LICENSE_FILE') ?? null,
    sqlServer,
    // kfb build takes the latest release; when NuGet cannot be reached the templates check says so instead of naming one.
    xperienceVersion: options.xperienceVersion
      ?? await (options.resolveXperienceVersion ?? (() => resolveLatestXperienceVersion({ timeoutMs: 10_000 })))().catch(() => 'the latest release (NuGet could not be reached)'),
    workspaceRoot: options.workspaceRoot ?? defaultWorkspaceRoot(),
    // In CI the real CLI may not run: the preflight then records the stub, and the Claude checks are skipped below.
    dryRun: ctx.claudeBlocked,
    warnOnly: true,
    claudeCommand: ctx.claude,
    harnessRoot: ctx.harnessRoot,
    log: { info: () => {}, warn: () => {} },
  });
  let safeSql = sqlServer;
  try {
    safeSql = redactedSqlServer(sqlServer);
  } catch {
    // an unreadable value has no password to hide
  }
  const byId = new Map<string, DoctorCheck>();
  for (const check of record.checks) {
    const id = PREFLIGHT_IDS[check.name] ?? check.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    byId.set(id, { id, status: check.status, message: check.detail.split(sqlServer).join(safeSql), fix: check.status !== 'ok' && check.remedy ? check.remedy.split(sqlServer).join(safeSql) : null });
  }
  const claudeOk = !ctx.claudeBlocked && claudeVersionOk(record);
  if (ctx.claudeBlocked) byId.set('claude-code', { id: 'claude-code', status: 'skipped', message: 'CI never runs the real claude CLI', fix: null });
  const servers = claudeOk ? record.mcpServers : {};
  if (claudeOk) byId.set('playwright-mcp', playwrightMcp(servers));
  if (process.platform !== 'win32' && !byId.has('git-longpaths')) byId.set('git-longpaths', { id: 'git-longpaths', status: 'skipped', message: 'not Windows', fix: null });
  byId.set('windows-longpaths', await windowsLongPaths());

  const installed = pluginInstalled(ctx.configDir, ctx.projectDir);
  byId.set('kentico-plugin-installed', installed.installed
    ? { id: 'kentico-plugin-installed', status: 'ok', message: installed.detail, fix: null }
    : { id: 'kentico-plugin-installed', status: 'blocker', message: `${installed.detail}; builders use its Xperience skills`, fix: `claude plugin marketplace add ${KENTICO_MARKETPLACE_REPO} && claude plugin install ${KENTICO_PLUGIN}` });
  const enabled = pluginEnabled(ctx.configDir, ctx.projectDir);
  byId.set('kentico-plugin-enabled', !installed.installed
    ? { id: 'kentico-plugin-enabled', status: 'skipped', message: 'the plugin is not installed', fix: null }
    : enabled.enabled
      ? { id: 'kentico-plugin-enabled', status: 'ok', message: enabled.detail, fix: null }
      : { id: 'kentico-plugin-enabled', status: 'blocker', message: enabled.detail, fix: `claude plugin enable ${KENTICO_PLUGIN}` });
  byId.set('management-api-mcp', await managementMcp());

  const unavailable = ctx.claudeBlocked ? 'CI never runs the real claude CLI' : 'Claude Code is not available (see claude-code)';
  const checks: DoctorCheck[] = [];
  for (const id of DOCTOR_CHECK_IDS) {
    const check = byId.get(id);
    if (check) checks.push(check);
    else if (id === 'docs-mcp-probe') checks.push({ id, status: 'skipped', message: 'run kfb doctor --probe to test the Docs MCP from a headless session (costs a few cents)', fix: null });
    else if (CLAUDE_DEPENDENT.has(id) && !claudeOk) checks.push({ id, status: 'skipped', message: unavailable, fix: null });
    else if (id === 'mcp-servers') checks.push({ id, status: 'ok', message: 'every registered MCP server is connected', fix: null });
    else checks.push({ id, status: 'skipped', message: 'not checked on this platform', fix: null });
    byId.delete(id);
  }
  checks.push(...byId.values());
  return { checks, servers, docs: docsServers(servers), claudeOk };
}

// --------------------------------------------------------------------------------------------- the probe ---

/** The Docs search tool name a headless session sees, e.g. mcp__claude_ai_Kentico_Docs_MCP__kentico_docs_search. */
const DOCS_SEARCH = /kentico[_-]?docs[_-]?search$/i;

/** Reads the probe session's stream-json output. */
export function parseProbeOutput(text: string): ProbeResult {
  let visible = false;
  let called = false;
  let authorised = false;
  let costUsd = 0;
  let initSeen = false;
  let errorText = '';
  const callIds = new Set<string>();
  let denied = false;
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim().startsWith('{')) continue;
    let event: Record<string, any>;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    if (event.type === 'system' && event.subtype === 'init') {
      initSeen = true;
      visible = (Array.isArray(event.tools) ? event.tools : []).some((tool: unknown) => DOCS_SEARCH.test(String(tool)));
    } else if (event.type === 'assistant') {
      for (const block of event.message?.content ?? []) {
        if (block?.type === 'tool_use' && DOCS_SEARCH.test(String(block.name))) {
          called = true;
          callIds.add(String(block.id));
        }
      }
    } else if (event.type === 'user') {
      for (const block of event.message?.content ?? []) {
        if (block?.type !== 'tool_result' || !callIds.has(String(block.tool_use_id))) continue;
        const content = typeof block.content === 'string' ? block.content : JSON.stringify(block.content ?? '');
        if (block.is_error || /unauthori[sz]ed|authenticat|oauth|permission|denied/i.test(content.slice(0, 400))) errorText ||= content.slice(0, 300);
        else authorised = true;
      }
    } else if (event.type === 'result') {
      costUsd = Number(event.total_cost_usd ?? 0) || 0;
      if (Array.isArray(event.permission_denials) && event.permission_denials.some((d: { tool_name?: string }) => DOCS_SEARCH.test(String(d?.tool_name)))) denied = true;
    }
  }
  const cost = ` (probe cost ${costUsd.toFixed(4)} USD)`;
  if (!initSeen) return { status: 'blocker', message: `the probe session did not start${cost}`, visible, called, authorised, costUsd, evidence: null };
  if (!visible) return { status: 'blocker', message: `a headless claude -p session does not see a Kentico Docs search tool${cost}`, visible, called, authorised, costUsd, evidence: null };
  if (authorised) return { status: 'ok', message: `a headless session sees the Kentico Docs search tool and its call returned results${cost}`, visible, called, authorised, costUsd, evidence: null };
  if (denied) return { status: 'blocker', message: `the Docs search tool is visible but the headless session was not permitted to call it${cost}`, visible, called, authorised, costUsd, evidence: null };
  if (called) return { status: 'blocker', message: `the Docs search tool is visible but its call failed (not authorised?): ${errorText || 'no result'}${cost}`, visible, called, authorised, costUsd, evidence: null };
  return { status: 'warning', message: `the Docs search tool is visible, but the probe session did not call it, so authorisation is unproven${cost}`, visible, called, authorised, costUsd, evidence: null };
}

/** The tiny headless session: haiku, a 0.05 USD cap, only the Docs MCP tools allowed, outside any repository. */
async function probeDocsMcp(ctx: Context, servers: string[]): Promise<ProbeResult> {
  const dir = await mkdtemp(path.join(tmpdir(), 'kfb-doctor-probe-'));
  const promptFile = path.join(dir, 'probe.prompt.md');
  await writeFile(promptFile, [
    'This is an automated connectivity check.',
    'Call the Kentico documentation search tool (its name ends in kentico_docs_search) exactly once, with the query "content types".',
    'Then reply with one line: PROBE-OK if the call returned results, or PROBE-FAILED: <reason> if the tool is missing or the call failed.',
  ].join('\n') + '\n', 'utf8');
  // A server-level rule allows every tool of that server; the names follow Claude Code's mcp__<server>__<tool> form.
  const allowed = servers.map((name) => `mcp__${name.replace(/[^A-Za-z0-9_-]/g, '_')}`);
  const argumentList = ['-p', '--model', 'haiku', '--max-budget-usd', '0.05', '--permission-prompts', 'none', ...(allowed.length > 0 ? ['--allowedTools', allowed.join(',')] : [])];
  const commandOptions: ClaudeCommandOptions = { command: ctx.claude, hostEnv: ctx.env };
  const run = await invokeClaudeHeadless({
    ...commandOptions, workspacePath: dir, promptFile, argumentList, timeoutMinutes: 3, idleTimeoutMinutes: 2,
    outputBaseName: 'probe', evidencePath: dir, sessionId: randomUUID(), outputFormat: 'stream-json', warn: () => {},
  });
  const text = readFileSync(run.stdOutPath, 'utf8');
  const result = parseProbeOutput(text);
  if (result.costUsd === 0) {
    const last = text.trim().split(/\r?\n/).pop() ?? '';
    try {
      result.costUsd = Number(getClaudeProperty(JSON.parse(last), 'total_cost_usd', 0)) || 0;
    } catch {
      // no result line
    }
  }
  return { ...result, evidence: run.stdOutPath };
}

// ------------------------------------------------------------------------------------------------- fixes ---

interface PlannedFix {
  id: string;
  command: string[];
  restart: boolean;
}

function planFixes(ctx: Context, checks: DoctorCheck[], servers: Record<string, string>, claudeOk: boolean): PlannedFix[] {
  const failing = (id: string) => checks.some((c) => c.id === id && (c.status === 'blocker' || c.status === 'warning'));
  const plan: PlannedFix[] = [];
  const claude = (...args: string[]) => [...ctx.claude, ...args];
  if (claudeOk) {
    if (failing('kentico-plugin-installed')) {
      if (!marketplaceKnown(ctx.configDir)) plan.push({ id: 'kentico-plugin-installed', command: claude('plugin', 'marketplace', 'add', KENTICO_MARKETPLACE_REPO), restart: true });
      plan.push({ id: 'kentico-plugin-installed', command: claude('plugin', 'install', KENTICO_PLUGIN), restart: true });
    } else if (failing('kentico-plugin-enabled')) {
      plan.push({ id: 'kentico-plugin-enabled', command: claude('plugin', 'enable', KENTICO_PLUGIN), restart: true });
    }
    // Only when no Docs server exists at all: one that needs authentication needs a human in /mcp, not another server.
    if (failing('docs-mcp') && docsServers(servers).length === 0) {
      plan.push({ id: 'docs-mcp', command: claude('mcp', 'add', '--transport', 'http', '--scope', 'user', 'kentico-docs', DOCS_MCP_URL), restart: true });
    }
    if (failing('playwright-mcp') && !Object.keys(servers).some((name) => /playwright/i.test(name))) {
      plan.push({ id: 'playwright-mcp', command: claude('mcp', 'add', '--scope', 'user', 'playwright', '--', 'npx', '@playwright/mcp@latest'), restart: true });
    }
  }
  const vendor = path.join(ctx.harnessRoot, 'vendor', 'design-validation');
  if (failing('design-comparer')) plan.push({ id: 'design-comparer', command: ['npm', '--prefix', vendor, 'ci'], restart: false });
  if (failing('design-comparer') || failing('playwright-chromium')) {
    plan.push({ id: 'playwright-chromium', command: ['npm', '--prefix', vendor, 'exec', '--', 'playwright', 'install', 'chromium'], restart: false });
  }
  return plan;
}

async function applyFixes(ctx: Context, plan: PlannedFix[]): Promise<DoctorFix[]> {
  const applied: DoctorFix[] = [];
  for (const fix of plan) {
    ctx.log(`fix: ${quote(fix.command)}`);
    const result = await capture(fix.command, fix.command.includes('--prefix') ? REPO_ROOT : tmpdir());
    const ok = result?.exitCode === 0;
    applied.push({ id: fix.id, command: quote(fix.command), exitCode: result?.exitCode ?? null, ok, restart: fix.restart && ok });
    if (!ok) ctx.log(`  failed (${result ? `exit ${result.exitCode}: ${`${result.stderr}${result.stdout}`.trim().split(/\r?\n/).slice(-2).join(' ')}` : 'not found'})`);
  }
  return applied;
}

// ---------------------------------------------------------------------------------------------- doctor ---

export async function runDoctor(options: DoctorOptions = {}): Promise<DoctorReport> {
  const env = options.env ?? process.env;
  const home = (process.platform === 'win32' ? getEnvValue(env, 'USERPROFILE') : env.HOME) ?? homedir();
  const claude = claudeCommand({ hostEnv: env });
  const ctx: Context = {
    options,
    env,
    configDir: options.claudeConfigDir ?? getEnvValue(env, 'CLAUDE_CONFIG_DIR') ?? path.join(home, '.claude'),
    projectDir: path.resolve(options.projectDir ?? process.cwd()),
    harnessRoot: options.harnessRoot ?? REPO_ROOT,
    claude,
    claudeBlocked: /^(true|1)$/i.test(getEnvValue(env, 'CI') ?? '') && !isStubCommand(claude),
    log: options.log ?? (() => {}),
  };

  let state = await collect(ctx);
  let fixesApplied: DoctorFix[] = [];
  if (options.fix) {
    const plan = planFixes(ctx, state.checks, state.servers, state.claudeOk);
    if (plan.length > 0) {
      fixesApplied = await applyFixes(ctx, plan);
      state = await collect(ctx);
    }
  }
  const restartRequired = fixesApplied.some((f) => f.restart);

  const probeIndex = state.checks.findIndex((c) => c.id === 'docs-mcp-probe');
  if (options.probe) {
    let check: DoctorCheck;
    if (ctx.claudeBlocked) check = { id: 'docs-mcp-probe', status: 'skipped', message: 'CI never runs the real claude CLI', fix: null };
    else if (!state.claudeOk) check = { id: 'docs-mcp-probe', status: 'skipped', message: 'Claude Code is not available (see claude-code)', fix: null };
    else if (restartRequired) check = { id: 'docs-mcp-probe', status: 'skipped', message: 'not run: --fix changed MCP servers or plugins; restart Claude Code and run kfb doctor --probe again', fix: null };
    else {
      ctx.log('probe: a headless claude -p session calls the Kentico Docs search tool (haiku, 0.05 USD cap)');
      const probe = await (options.probeSession ?? ((servers: string[]) => probeDocsMcp(ctx, servers)))(state.docs);
      check = {
        id: 'docs-mcp-probe', status: probe.status, message: `${probe.message}${probe.evidence ? `; evidence ${probe.evidence}` : ''}`,
        fix: probe.status === 'ok' ? null : probe.visible
          ? 'authorise the Docs MCP: run /mcp in Claude Code and complete its sign-in, then kfb doctor --probe'
          : `add the claude.ai Kentico Docs connector, or: claude mcp add --transport http --scope user kentico-docs ${DOCS_MCP_URL} (then authorise it in /mcp)`,
      };
    }
    state.checks[probeIndex] = check;
  }

  const blockers = state.checks.filter((c) => c.status === 'blocker');
  const ready = blockers.length === 0;
  const parts = [ready ? 'Ready: no blocker.' : `Not ready: ${blockers.length} blocker(s) (${blockers.map((b) => b.id).join(', ')}).`];
  if (restartRequired) parts.push(RESTART_MESSAGE);
  else if (options.fix && fixesApplied.length === 0) parts.push('Nothing to fix automatically; the remaining fixes need a person.');
  return { schemaVersion: 1, checks: state.checks, restartRequired, ready, fixesApplied, message: parts.join(' ') };
}

export const DOCTOR_USAGE = `Usage:
  kfb doctor [--fix] [--probe] [--json] [--license <file>] [--sql-server <instance>] [--workspace-root <dir>]
             [--project <dir>] [--xperience-version <v>]

Checks this machine for what kfb needs: the build preflight (Node, npm, git, .NET, the Xperience templates, SQL,
licence path, disk, Claude Code, the Docs MCP, the design comparer's Playwright and Chromium), Windows long paths,
the kentico-web-development plugin (installed and enabled), the Playwright MCP and @kentico/management-api-mcp.

  --fix          Perform the safe, idempotent installs: claude plugin marketplace add / install / enable, claude mcp add
                 (Docs, Playwright; user scope), npm ci and playwright install chromium for the design comparer. Never
                 touches secrets, the registry or git config. When MCP servers or plugins changed: restartRequired.
  --probe        Also start one tiny headless claude -p session (haiku, --max-budget-usd 0.05) that calls the Kentico
                 Docs search tool, to show it is visible and authorised to headless sessions. Costs a few cents.
  --project      Where project-scoped Claude settings are read (.claude/settings*.json); default the current folder
  --xperience-version  The version the templates check compares with; default the latest stable release on NuGet,
                 which kfb build uses
  --json         Print one JSON object on stdout:
                   { "schemaVersion": 1, "kind": "kfb-doctor", "exitCode", "error", "checks": [ { "id", "status":
                     "ok|warning|blocker|skipped", "message",
                     "fix" } ], "restartRequired", "ready", "fixesApplied": [ { "id", "command", "exitCode", "ok",
                     "restart" } ], "message" }
                 Check ids (always all present, in this order): ${DOCTOR_CHECK_IDS.join(', ')}.

Exit codes: 0 ready (no blocker), 1 a blocker remains, 2 usage error. After a fix that sets restartRequired, restart
Claude Code before anything else: MCP servers and plugins load only at session start.`;
