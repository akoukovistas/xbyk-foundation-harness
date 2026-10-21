// Parity tier R2: compares one real POC run with one real Node run of the same stage and writes a markdown report with
// a PASS/FAIL line per criterion (docs/ROADMAP.md, M5; the approved plan's R2 criteria):
//
//   1. rendered prompts (evidence/<stage>/prompt-*.md, requirements.md) byte-identical after Tokeniser normalisation
//   2. Claude argument vectors identical for the same work package
//   3. the Node stage is green, every gate passes and both judges pass
//   4. fix passes <= POC + 1
//   5. stage wall time (stage-start to checkpoint, step 01 excluded) <= 1.25 x POC
//   6. total builder tokens (input + output + cache creation + cache read, fixes included) within +-30 %
//   7. no terminal state class in Node that the POC run did not have
//
// Fix briefs and judge prompts depend on what the builders did, so they are reported as informational diffs only.
// The report names files, never their content: no site copy, no secrets, no ports, no absolute paths.
//
//   node tools/parity/compare-runs.ts --poc <pocRunDir> --poc-harness <root> --poc-workspace <ws>
//     --node <nodeRunDir> [--node-harness <root>] --node-workspace <ws> --stage 02-brochure_site --out <report.md>
//
// Exit 0 when every criterion passes, 1 when one fails, 2 on a usage error.
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { builderArguments, collectAllowedTools } from '../../src/claude/arguments.ts';
import type { Effort } from '../../src/claude/arguments.ts';
import { buildClaudeArguments } from '../../src/claude/runner.ts';
import { Tokeniser } from './normalise.ts';

export const WALL_TIME_LIMIT = 1.25;
export const TOKEN_TOLERANCE = 0.3;
export const EXTRA_FIX_PASSES = 1;

export interface RunInput {
  runDir: string;
  harnessRoot: string;
  workspaceDir: string | null;
}

export interface TokenUsage {
  input: number;
  output: number;
  cacheCreation: number;
  cacheRead: number;
  total: number;
}

export type ArgvSource = 'recorded' | 'reconstructed' | 'missing';

export interface BuilderSummary {
  /** `<workPackageId>#<attempt>`, e.g. `02.4-1#1` or `fix1#1`. */
  key: string;
  workPackageId: string;
  attempt: number;
  outcome: string;
  terminalStateClass: string;
  seconds: number | null;
  costUsd: number | null;
  tokens: TokenUsage | null;
  rateLimitEvents: number;
  claudeVersion: string | null;
  /** The tokenised command line (`claude <args joined by spaces>`), or null when it is missing. */
  argv: string | null;
  argvSource: ArgvSource;
}

export interface GateSummary {
  passed: boolean;
  blockers: number;
  findings: number;
}

export interface JudgeSummary {
  kind: string;
  attempt: number;
  verdict: string;
  blockers: number;
}

export interface StageSummary {
  runId: string;
  stage: string;
  harnessCommit: string | null;
  claudeVersion: string | null;
  budgetCapUsd: number | null;
  stageOutcome: string | null;
  fixAttempts: number;
  stageSeconds: number | null;
  /** Number of stage-start events for the stage (more than one means a resume, and the wall time includes the gap). */
  stageStarts: number;
  builders: BuilderSummary[];
  gatesFirstPass: Record<string, { passed: boolean; blockers: number }>;
  gatesFinal: Record<string, GateSummary>;
  judges: JudgeSummary[];
  /** Criteria texts: prompt-*.md and requirements.md, tokenised, LF line ends. */
  prompts: Record<string, string>;
  /** Informational texts: FIX-BRIEF*.md, and the last judge-<kind>-<n>.prompt.md of each kind. */
  infoTexts: Record<string, string>;
  /** sha256 of the tokenised stage-spec.resolved.json, null when absent. */
  stageSpecHash: string | null;
  totalTokens: TokenUsage;
  totalCostUsd: number;
  terminalClasses: string[];
  /** Prompt files with a non-ASCII character (D-07: the POC hands them to Claude through the console code page). */
  nonAsciiPrompts: string[];
  /** Prompt files listing hashtable properties as pages (D-02). */
  hashtablePagePrompts: string[];
}

export type Verdict = 'PASS' | 'FAIL';

export interface Criterion {
  id: number;
  title: string;
  verdict: Verdict;
  detail: string;
}

export interface TextDiff {
  file: string;
  status: 'identical' | 'differs' | 'poc only' | 'node only';
  /** First differing line (1-based) when both exist. */
  line?: number;
  pocLines?: number;
  nodeLines?: number;
  pocHash?: string;
  nodeHash?: string;
}

export interface ArgvDiff {
  key: string;
  status: 'identical' | 'differs' | 'poc only' | 'node only' | 'not recorded';
  pocSource: ArgvSource | null;
  nodeSource: ArgvSource | null;
  /** Token-level differences, values tokenised and scrubbed of absolute paths. */
  differences: string[];
}

export interface Comparison {
  stage: string;
  poc: StageSummary;
  node: StageSummary;
  criteria: Criterion[];
  promptDiffs: TextDiff[];
  infoDiffs: TextDiff[];
  argvDiffs: ArgvDiff[];
}

// ---------------------------------------------------------------------------------------------------------------
// Reading one run
// ---------------------------------------------------------------------------------------------------------------

async function readJson(file: string): Promise<unknown> {
  if (!existsSync(file)) return null;
  return JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
}

async function readJsonLines(file: string): Promise<Record<string, unknown>[]> {
  if (!existsSync(file)) return [];
  const out: Record<string, unknown>[] = [];
  for (const line of (await readFile(file, 'utf8')).split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line.replace(/^\uFEFF/, '')) as Record<string, unknown>);
    } catch {
      // A run still being written may end in a partial line.
    }
  }
  return out;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function num(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value);
  return null;
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function sha(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 12);
}

export function sumUsage(usage: unknown): TokenUsage | null {
  const u = asRecord(usage);
  if (Object.keys(u).length === 0) return null;
  const input = num(u.input_tokens) ?? 0;
  const output = num(u.output_tokens) ?? 0;
  const cacheCreation = num(u.cache_creation_input_tokens) ?? 0;
  const cacheRead = num(u.cache_read_input_tokens) ?? 0;
  return { input, output, cacheCreation, cacheRead, total: input + output + cacheCreation + cacheRead };
}

function addUsage(a: TokenUsage, b: TokenUsage | null): TokenUsage {
  if (!b) return a;
  return {
    input: a.input + b.input,
    output: a.output + b.output,
    cacheCreation: a.cacheCreation + b.cacheCreation,
    cacheRead: a.cacheRead + b.cacheRead,
    total: a.total + b.total,
  };
}

const ZERO_USAGE: TokenUsage = { input: 0, output: 0, cacheCreation: 0, cacheRead: 0, total: 0 };

/**
 * Rebuilds a builder's command line the way both harnesses build it (src/claude/arguments.ts, the port of
 * Invoke-StageBuilder.ps1), for a run whose result record has no `command`. The allow list and MCP config come from the
 * workspace as it is now, which may have changed since the session ran - the report says so.
 */
export async function reconstructBuilderCommand(record: Record<string, unknown>, input: RunInput, stage: string): Promise<string | null> {
  if (!input.workspaceDir) return null;
  const harnessDir = path.join(input.workspaceDir, '.harness');
  const mcpConfigPath = existsSync(path.join(harnessDir, 'mcp-servers.json'))
    ? path.join(harnessDir, 'mcp-servers.json')
    : existsSync(path.join(input.workspaceDir, '.mcp.json'))
      ? path.join(input.workspaceDir, '.mcp.json')
      : null;
  const settings = await readJson(path.join(input.workspaceDir, '.claude', 'settings.json'));
  const mcpConfig = mcpConfigPath ? await readJson(mcpConfigPath) : null;
  const buildResources = path.join(input.runDir, 'stages', stage, 'build_resources');
  const resume = str(record.resumedSessionId);
  const args = builderArguments({
    model: str(record.model) ?? undefined,
    effort: (str(record.effort) ?? undefined) as Effort | undefined,
    maxBudgetUsd: num(record.maxBudgetUsd) ?? 0,
    mcpConfigPath,
    allowedTools: collectAllowedTools(settings, mcpConfig),
    buildResourcesPath: existsSync(buildResources) ? buildResources : null,
    resumeSessionId: resume,
  });
  const full = buildClaudeArguments(args, {
    outputFormat: 'stream-json',
    sessionId: resume ? null : str(record.sessionId),
    debugFile: str(record.debugFile),
  });
  return ['claude', ...full].join(' ');
}

/** `claude.exe`, `C:\...\claude.cmd` and `claude` are the same executable for the comparison. */
function normaliseExecutable(command: string): string {
  const match = /^("[^"]+"|\S+)(.*)$/s.exec(command);
  if (!match) return command;
  const exe = path.basename(match[1].replace(/"/g, '')).replace(/\.(exe|cmd|bat|ps1)$/i, '');
  return `${exe}${match[2]}`;
}

async function listFiles(dir: string): Promise<string[]> {
  if (!existsSync(dir)) return [];
  return (await readdir(dir, { withFileTypes: true })).filter((e) => e.isFile()).map((e) => e.name).sort();
}

export async function summariseStage(input: RunInput, stage: string): Promise<StageSummary> {
  const tokens = new Tokeniser({ runDir: input.runDir, workspaceDir: input.workspaceDir, harnessRoot: input.harnessRoot, exitCode: 0 });
  const journal = await readJsonLines(path.join(input.runDir, 'run-journal.jsonl'));
  for (const event of journal) {
    const sessionId = str(event.sessionId);
    if (!sessionId) continue;
    if (event.event === 'wp-start') tokens.nameSession(sessionId, `${event.workPackageId}#${event.attempt ?? 1}`);
    if (event.event === 'judge' && event.phase === 'start') tokens.nameSession(sessionId, `judge-${event.kind}#${event.attempt ?? 1}`);
  }
  const stageEvents = journal.filter((e) => e.stageId === stage);

  const buildResult = asRecord(await readJson(path.join(input.runDir, 'build-result.json')));
  const stageResult = asRecord((Array.isArray(buildResult.stages) ? buildResult.stages : []).find((s) => asRecord(s).id === stage));
  const environment = asRecord(await readJson(path.join(input.runDir, 'environment.json')));

  const evidenceDir = path.join(input.runDir, 'evidence', stage);
  const files = await listFiles(evidenceDir);

  // Builders, every attempt and fix pass.
  const builders: BuilderSummary[] = [];
  for (const name of files) {
    const match = /^builder-(.+)-(\d+)\.result\.json$/.exec(name);
    if (!match) continue;
    const record = asRecord(await readJson(path.join(evidenceDir, name)));
    let argvSource: ArgvSource = 'missing';
    let command = str(record.command);
    if (command) argvSource = 'recorded';
    else {
      command = await reconstructBuilderCommand(record, input, stage);
      if (command) argvSource = 'reconstructed';
    }
    builders.push({
      key: `${match[1]}#${Number(match[2])}`,
      workPackageId: match[1],
      attempt: Number(match[2]),
      outcome: str(record.outcome) ?? 'unknown',
      terminalStateClass: str(record.terminalStateClass) ?? 'unknown',
      seconds: num(record.wallClockSeconds),
      costUsd: num(record.totalCostUsd),
      tokens: sumUsage(record.usage),
      rateLimitEvents: num(record.rateLimitEvents) ?? 0,
      claudeVersion: str(record.claudeVersion),
      argv: command ? tokens.text(normaliseExecutable(command)) : null,
      argvSource,
    });
  }
  builders.sort((a, b) => a.key.localeCompare(b.key, 'en', { numeric: true }));

  // Gates: the first result of each gate in the stage's journal (before any fix pass), and the final evidence.
  const gatesFirstPass: StageSummary['gatesFirstPass'] = {};
  const firstFix = stageEvents.findIndex((e) => e.event === 'fix');
  for (const event of firstFix === -1 ? stageEvents : stageEvents.slice(0, firstFix)) {
    if (event.event !== 'gate') continue;
    const gate = str(event.gate);
    if (gate && !(gate in gatesFirstPass)) gatesFirstPass[gate] = { passed: event.passed === true, blockers: num(event.blockerCount) ?? 0 };
  }
  const gatesFinal: StageSummary['gatesFinal'] = {};
  for (const name of await listFiles(path.join(evidenceDir, 'gates'))) {
    const match = /^gate-(.+)\.json$/.exec(name);
    if (!match) continue;
    const gate = asRecord(await readJson(path.join(evidenceDir, 'gates', name)));
    const findings = Array.isArray(gate.findings) ? gate.findings.map(asRecord) : [];
    gatesFinal[match[1]] = {
      passed: gate.passed === true,
      blockers: findings.filter((f) => f.severity === 'blocker').length,
      findings: findings.length,
    };
  }

  // Judges: the latest attempt of each kind.
  const latestJudge = new Map<string, JudgeSummary>();
  for (const name of files) {
    const match = /^judge-(static|runtime)-(\d+)\.json$/.exec(name);
    if (!match) continue;
    const record = asRecord(await readJson(path.join(evidenceDir, name)));
    const attempt = Number(match[2]);
    const previous = latestJudge.get(match[1]);
    if (previous && previous.attempt > attempt) continue;
    latestJudge.set(match[1], { kind: match[1], attempt, verdict: str(record.verdict) ?? 'unknown', blockers: num(record.blockerCount) ?? 0 });
  }

  // Texts.
  const prompts: Record<string, string> = {};
  const infoTexts: Record<string, string> = {};
  const judgeAttempts: Record<string, number> = {};
  const nonAsciiPrompts: string[] = [];
  const hashtablePagePrompts: string[] = [];
  let stageSpecHash: string | null = null;
  for (const name of files) {
    const read = async () => tokens.text((await readFile(path.join(evidenceDir, name), 'utf8')).replace(/^\uFEFF/, '').replace(/\r\n/g, '\n'));
    if (/^prompt-.+\.md$/.test(name) || name === 'requirements.md') {
      const text = await read();
      prompts[name] = text;
      if (/[^\x00-\x7F]/.test(text)) nonAsciiPrompts.push(name);
      if (/\bIsFixedSize\b/.test(text)) hashtablePagePrompts.push(name);
    } else if (/^FIX-BRIEF.*\.md$/.test(name)) {
      infoTexts[name] = await read();
    } else if (/^judge-(static|runtime)-\d+\.prompt\.md$/.test(name)) {
      // Judges are numbered by the gate pass they graded, so pair the last prompt of each kind.
      const kind = /^judge-(static|runtime)-(\d+)/.exec(name)!;
      const key = `judge-${kind[1]} (last attempt)`;
      const attempt = Number(kind[2]);
      if (!(key in judgeAttempts) || judgeAttempts[key] < attempt) {
        judgeAttempts[key] = attempt;
        infoTexts[key] = await read();
      }
    } else if (name === 'stage-spec.resolved.json') {
      stageSpecHash = sha(await read());
    }
  }

  // Wall time: the stage's first start to its checkpoint (or its end when there is no checkpoint).
  const stageStarts = stageEvents.filter((e) => e.event === 'stage-start');
  const finish = [...stageEvents].reverse().find((e) => e.event === 'checkpoint') ?? [...stageEvents].reverse().find((e) => e.event === 'stage-end');
  const startAt = stageStarts.length > 0 ? Date.parse(String(stageStarts[0].at)) : NaN;
  const finishAt = finish ? Date.parse(String(finish.at)) : NaN;
  const stageSeconds = Number.isFinite(startAt) && Number.isFinite(finishAt) ? Math.round((finishAt - startAt) / 100) / 10 : null;

  const stageEnd = [...stageEvents].reverse().find((e) => e.event === 'stage-end');
  const fixEvents = stageEvents.filter((e) => e.event === 'fix').length;
  const commit = str(buildResult.harnessCommit);

  return {
    runId: path.basename(path.resolve(input.runDir)),
    stage,
    harnessCommit: commit ? commit.slice(0, 7) : null,
    claudeVersion: str(environment.claude) ?? str(buildResult.claudeVersion),
    budgetCapUsd: num(asRecord(buildResult.budget).capUsd),
    stageOutcome: str(stageResult.outcome) ?? str(stageEnd?.outcome),
    fixAttempts: num(stageResult.fixAttempts) ?? fixEvents,
    stageSeconds,
    stageStarts: stageStarts.length,
    builders,
    gatesFirstPass,
    gatesFinal,
    judges: [...latestJudge.values()].sort((a, b) => a.kind.localeCompare(b.kind)),
    prompts,
    infoTexts,
    stageSpecHash,
    totalTokens: builders.reduce((sum, b) => addUsage(sum, b.tokens), ZERO_USAGE),
    totalCostUsd: builders.reduce((sum, b) => sum + (b.costUsd ?? 0), 0),
    terminalClasses: [...new Set(builders.map((b) => b.terminalStateClass))].sort(),
    nonAsciiPrompts,
    hashtablePagePrompts,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Comparing
// ---------------------------------------------------------------------------------------------------------------

/** Replaces whatever absolute path the Tokeniser did not recognise, so no user path reaches the report. */
export function scrub(text: string): string {
  return text
    .replace(/[A-Za-z]:[\\/][^\s"'`|)]*/g, '<abs-path>')
    .replace(/(^|[\s"'=])\/(Users|home|private|var|tmp)\/[^\s"'`|)]*/g, '$1<abs-path>')
    .replace(/\b(localhost|127\.0\.0\.1):\d{2,5}\b/g, '$1:<port>');
}

export function diffTexts(poc: Record<string, string>, node: Record<string, string>): TextDiff[] {
  const names = [...new Set([...Object.keys(poc), ...Object.keys(node)])].sort();
  return names.map((file) => {
    const a = poc[file];
    const b = node[file];
    if (a === undefined) return { file, status: 'node only', nodeHash: sha(b) };
    if (b === undefined) return { file, status: 'poc only', pocHash: sha(a) };
    if (a === b) return { file, status: 'identical' };
    const al = a.split('\n');
    const bl = b.split('\n');
    let line = al.findIndex((text, i) => text !== bl[i]);
    if (line === -1) line = al.length;
    return { file, status: 'differs', line: line + 1, pocLines: al.length, nodeLines: bl.length, pocHash: sha(a), nodeHash: sha(b) };
  });
}

/** Token-level differences of two command lines (split on whitespace), as `position: poc -> node`, values scrubbed. */
export function diffArgv(poc: string, node: string): string[] {
  const a = poc.split(/\s+/).filter(Boolean);
  const b = node.split(/\s+/).filter(Boolean);
  const out: string[] = [];
  if (a.length !== b.length) out.push(`token count ${a.length} -> ${b.length}`);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i] === b[i]) continue;
    const flag = [...a.slice(0, i)].reverse().find((t) => t.startsWith('--')) ?? '';
    out.push(`#${i}${flag ? ` (after ${flag})` : ''}: ${a[i] === undefined ? '(none)' : `\`${scrub(a[i])}\``} -> ${b[i] === undefined ? '(none)' : `\`${scrub(b[i])}\``}`);
    if (out.length >= 12) {
      out.push('...');
      break;
    }
  }
  return out;
}

export function compareArgv(poc: BuilderSummary[], node: BuilderSummary[]): ArgvDiff[] {
  const p = new Map(poc.map((b) => [b.key, b]));
  const n = new Map(node.map((b) => [b.key, b]));
  const keys = [...new Set([...p.keys(), ...n.keys()])].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  return keys.map((key) => {
    const a = p.get(key);
    const b = n.get(key);
    const base = { key, pocSource: a?.argvSource ?? null, nodeSource: b?.argvSource ?? null };
    if (!a) return { ...base, status: 'node only', differences: [] };
    if (!b) return { ...base, status: 'poc only', differences: [] };
    if (a.argv === null || b.argv === null) return { ...base, status: 'not recorded', differences: [] };
    if (a.argv === b.argv) return { ...base, status: 'identical', differences: [] };
    return { ...base, status: 'differs', differences: diffArgv(a.argv, b.argv) };
  });
}

function ratio(node: number | null, poc: number | null): number | null {
  if (node === null || poc === null || poc === 0) return null;
  return node / poc;
}

function fmtRatio(value: number | null): string {
  return value === null ? 'n/a' : value.toFixed(3);
}

export function compareStages(poc: StageSummary, node: StageSummary): Comparison {
  const promptDiffs = diffTexts(poc.prompts, node.prompts);
  const infoDiffs = diffTexts(poc.infoTexts, node.infoTexts);
  const argvDiffs = compareArgv(poc.builders, node.builders);
  const criteria: Criterion[] = [];

  // 1. Prompts.
  {
    const bad = promptDiffs.filter((d) => d.status !== 'identical');
    const ok = promptDiffs.length > 0 && bad.length === 0;
    criteria.push({
      id: 1,
      title: 'Rendered prompts and requirements.md byte-identical after normalisation',
      verdict: ok ? 'PASS' : 'FAIL',
      detail: promptDiffs.length === 0
        ? 'no prompt-*.md or requirements.md in either run'
        : `${promptDiffs.length - bad.length}/${promptDiffs.length} identical${bad.length ? `; differ: ${bad.map((d) => `${d.file} (${d.status})`).join(', ')}` : ''}`,
    });
  }

  // 2. Argument vectors of the work packages both runs have.
  {
    const common = argvDiffs.filter((d) => d.status === 'identical' || d.status === 'differs' || d.status === 'not recorded');
    const bad = common.filter((d) => d.status !== 'identical');
    const unmatched = argvDiffs.filter((d) => d.status === 'poc only' || d.status === 'node only');
    criteria.push({
      id: 2,
      title: 'Claude argument vectors identical for the same work package',
      verdict: common.length > 0 && bad.length === 0 ? 'PASS' : 'FAIL',
      detail: `${common.length - bad.length}/${common.length} identical${bad.length ? `; differ: ${bad.map((d) => `${d.key} (${d.status})`).join(', ')}` : ''}${
        unmatched.length ? `; only in one run (not compared): ${unmatched.map((d) => `${d.key} (${d.status})`).join(', ')}` : ''}`,
    });
  }

  // 3. Node stage green, gates, judges.
  {
    const failedGates = Object.entries(node.gatesFinal).filter(([, g]) => !g.passed).map(([name]) => name);
    const judgeProblems: string[] = [];
    for (const kind of ['static', 'runtime']) {
      const judge = node.judges.find((j) => j.kind === kind);
      if (!judge) judgeProblems.push(`${kind} missing`);
      else if (judge.verdict !== 'pass') judgeProblems.push(`${kind} ${judge.verdict}`);
    }
    const gatesPresent = Object.keys(node.gatesFinal).length > 0;
    const ok = node.stageOutcome === 'green' && gatesPresent && failedGates.length === 0 && judgeProblems.length === 0;
    criteria.push({
      id: 3,
      title: 'Node stage green, every gate passing, both judges pass',
      verdict: ok ? 'PASS' : 'FAIL',
      detail: `outcome ${node.stageOutcome ?? 'none'}; gates ${gatesPresent ? `${Object.keys(node.gatesFinal).length - failedGates.length}/${Object.keys(node.gatesFinal).length} passed` : 'none recorded'}${
        failedGates.length ? ` (failed: ${failedGates.join(', ')})` : ''}; judges ${judgeProblems.length ? judgeProblems.join(', ') : 'static pass, runtime pass'}`,
    });
  }

  // 4. Fix passes.
  criteria.push({
    id: 4,
    title: `Fix passes <= POC + ${EXTRA_FIX_PASSES}`,
    verdict: node.fixAttempts <= poc.fixAttempts + EXTRA_FIX_PASSES ? 'PASS' : 'FAIL',
    detail: `POC ${poc.fixAttempts}, Node ${node.fixAttempts}`,
  });

  // 5. Wall time.
  {
    const r = ratio(node.stageSeconds, poc.stageSeconds);
    criteria.push({
      id: 5,
      title: `Stage wall time <= ${WALL_TIME_LIMIT} x POC (stage start to checkpoint)`,
      verdict: r !== null && r <= WALL_TIME_LIMIT ? 'PASS' : 'FAIL',
      detail: `POC ${poc.stageSeconds ?? 'n/a'} s, Node ${node.stageSeconds ?? 'n/a'} s, ratio ${fmtRatio(r)}`,
    });
  }

  // 6. Tokens.
  {
    const r = ratio(node.totalTokens.total, poc.totalTokens.total);
    criteria.push({
      id: 6,
      title: `Total builder tokens within +-${TOKEN_TOLERANCE * 100} %`,
      verdict: r !== null && Math.abs(r - 1) <= TOKEN_TOLERANCE + 1e-12 ? 'PASS' : 'FAIL',
      detail: `POC ${poc.totalTokens.total.toLocaleString('en-US')}, Node ${node.totalTokens.total.toLocaleString('en-US')}, ratio ${fmtRatio(r)}`,
    });
  }

  // 7. Terminal state classes.
  {
    const extra = node.terminalClasses.filter((c) => !poc.terminalClasses.includes(c));
    criteria.push({
      id: 7,
      title: 'No terminal state class in Node that the POC run did not have',
      verdict: node.builders.length > 0 && extra.length === 0 ? 'PASS' : 'FAIL',
      detail: `POC {${poc.terminalClasses.join(', ')}}, Node {${node.terminalClasses.join(', ')}}${extra.length ? `; new: ${extra.join(', ')}` : ''}`,
    });
  }

  return { stage: poc.stage, poc, node, criteria, promptDiffs, infoDiffs, argvDiffs };
}

// ---------------------------------------------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------------------------------------------

function cell(value: unknown): string {
  if (value === null || value === undefined) return '-';
  return String(value).replace(/\|/g, '\\|');
}

function money(value: number | null): string {
  return value === null ? '-' : `$${value.toFixed(2)}`;
}

function count(value: number | null | undefined): string {
  return value === null || value === undefined ? '-' : value.toLocaleString('en-US');
}

const ARGV_SOURCE_NOTE: Record<ArgvSource, string> = {
  recorded: 'the `command` field of `builder-<wp>-<attempt>.result.json` (the runner\'s executable and argument list joined by spaces)',
  reconstructed: 'rebuilt with `src/claude/arguments.ts` from the result record and the workspace as it is now (allow list and MCP config may have changed since the session ran)',
  missing: 'not available',
};

// Declared differences (parity/KNOWN-POC-DIFFERENCES.md) that can show in a real run, and how.
function knownDifferences(c: Comparison): [string, string][] {
  const rows: [string, string][] = [];
  const nonAscii = [...new Set([...c.poc.nonAsciiPrompts, ...c.node.nonAsciiPrompts])];
  rows.push([
    'D-07',
    nonAscii.length > 0
      ? `Applies: ${nonAscii.length} prompt file(s) contain non-ASCII characters (${nonAscii.join(', ')}). Criterion 1 compares the files as written, but the POC hands them to Claude through the console code page, so its sessions saw a degraded prompt; Node sends UTF-8. Session behaviour, tokens and time may differ for that reason.`
      : 'Does not apply: every prompt is ASCII.',
  ]);
  const pocHash = c.poc.hashtablePagePrompts.length;
  const nodeHash = c.node.hashtablePagePrompts.length;
  rows.push([
    'D-02',
    pocHash === 0 && nodeHash === 0
      ? 'No prompt lists hashtable properties as pages.'
      : `POC ${pocHash} / Node ${nodeHash} prompt(s) list hashtable properties (\`IsFixedSize\` ...) as pages${pocHash === nodeHash ? ' - reproduced on purpose while parity is proven' : ' - the Node page list differs from the POC\'s, check the D-02 switch'}.`,
  ]);
  rows.push(['D-08', 'Applies to wall times and timeout classes: the POC ends a session at stdout EOF and checks the deadline only when stdout is quiet; Node ends it when the process exits and checks every 200 ms.']);
  rows.push(['D-11', 'Gate command lines differ (`cmd.exe /d /s /c npm ...` vs `npm ...`); verdicts are unaffected.']);
  rows.push(['D-12', `Run budget cap: POC ${c.poc.budgetCapUsd ?? 'n/a'}, Node ${c.node.budgetCapUsd ?? 'n/a'} USD${c.poc.budgetCapUsd === c.node.budgetCapUsd ? '' : ' - parity runs should pass the POC values explicitly'}.`]);
  rows.push(['D-13', 'Concurrent gates get the same environment as sequential ones in Node; no verdict changed in the T2 replay.']);
  return rows;
}

function fairness(c: Comparison): string[] {
  const notes: string[] = [];
  if (c.poc.claudeVersion !== c.node.claudeVersion) notes.push(`Claude CLI versions differ: POC ${c.poc.claudeVersion ?? 'n/a'}, Node ${c.node.claudeVersion ?? 'n/a'}.`);
  const builderVersions = (s: StageSummary) => [...new Set(s.builders.map((b) => b.claudeVersion).filter(Boolean))];
  for (const [label, s] of [['POC', c.poc], ['Node', c.node]] as const) {
    const versions = builderVersions(s);
    if (versions.length > 1) notes.push(`${label} builders ran on more than one Claude CLI version: ${versions.join(', ')}.`);
  }
  if (c.poc.stageSpecHash !== c.node.stageSpecHash) {
    notes.push(`The resolved stage specs differ (POC ${c.poc.stageSpecHash ?? 'none'}, Node ${c.node.stageSpecHash ?? 'none'}): the runs did not build from the same inputs, so prompt diffs say nothing about the port.`);
  }
  for (const [label, s] of [['POC', c.poc], ['Node', c.node]] as const) {
    if (s.stageStarts > 1) notes.push(`${label} started the stage ${s.stageStarts} times (resumed): its wall time includes the gap between attempts.`);
    if (s.stageSeconds === null) notes.push(`${label} has no stage start and checkpoint pair yet (stage not finished?).`);
    const rl = s.builders.reduce((sum, b) => sum + b.rateLimitEvents, 0);
    if (rl > 0) notes.push(`${label} builders saw ${rl} rate-limit event(s); waits count against wall time.`);
    const missing = s.builders.filter((b) => b.argvSource !== 'recorded').map((b) => b.key);
    if (missing.length) notes.push(`${label} argv not recorded for ${missing.join(', ')}.`);
  }
  return notes;
}

export function renderReport(c: Comparison, generatedAt: Date = new Date()): string {
  const out: string[] = [];
  const allPass = c.criteria.every((k) => k.verdict === 'PASS');
  out.push(`# R2 parity: ${c.stage}`);
  out.push('');
  out.push(`Generated ${generatedAt.toISOString().slice(0, 10)} by \`tools/parity/compare-runs.ts\`. Overall: **${allPass ? 'PASS' : 'FAIL'}** (${c.criteria.filter((k) => k.verdict === 'PASS').length}/${c.criteria.length} criteria).`);
  out.push('');
  out.push('| | POC | Node |');
  out.push('|---|---|---|');
  out.push(`| Run | ${cell(c.poc.runId)} | ${cell(c.node.runId)} |`);
  out.push(`| Harness commit | ${cell(c.poc.harnessCommit)} | ${cell(c.node.harnessCommit)} |`);
  out.push(`| Claude CLI (environment.json) | ${cell(c.poc.claudeVersion)} | ${cell(c.node.claudeVersion)} |`);
  out.push(`| Stage outcome | ${cell(c.poc.stageOutcome)} | ${cell(c.node.stageOutcome)} |`);
  out.push(`| Stage wall time (s) | ${cell(c.poc.stageSeconds)} | ${cell(c.node.stageSeconds)} |`);
  out.push(`| Fix passes | ${c.poc.fixAttempts} | ${c.node.fixAttempts} |`);
  out.push(`| Builder sessions | ${c.poc.builders.length} | ${c.node.builders.length} |`);
  out.push(`| Builder cost | ${money(c.poc.totalCostUsd)} | ${money(c.node.totalCostUsd)} |`);
  out.push(`| Builder tokens | ${count(c.poc.totalTokens.total)} | ${count(c.node.totalTokens.total)} |`);
  out.push(`| Resolved stage spec (sha256/12) | ${cell(c.poc.stageSpecHash)} | ${cell(c.node.stageSpecHash)} |`);
  out.push('');

  out.push('## Criteria');
  out.push('');
  out.push('| # | Criterion | Result | Detail |');
  out.push('|---|---|---|---|');
  for (const k of c.criteria) out.push(`| ${k.id} | ${cell(k.title)} | **${k.verdict}** | ${cell(scrub(k.detail))} |`);
  out.push('');

  const notes = fairness(c);
  out.push('## Fairness notes');
  out.push('');
  if (notes.length === 0) out.push('None: same Claude CLI, same inputs, no resume, no rate limits, argv recorded on both sides.');
  for (const note of notes) out.push(`- ${scrub(note)}`);
  out.push('');

  out.push('## Work packages');
  out.push('');
  out.push('| Session | Outcome POC / Node | Class POC / Node | Seconds POC / Node | Cost POC / Node | Tokens POC / Node | Tokens ratio |');
  out.push('|---|---|---|---|---|---|---|');
  const keys = [...new Set([...c.poc.builders, ...c.node.builders].map((b) => b.key))].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  for (const key of keys) {
    const p = c.poc.builders.find((b) => b.key === key);
    const n = c.node.builders.find((b) => b.key === key);
    out.push(`| ${cell(key)} | ${cell(p?.outcome)} / ${cell(n?.outcome)} | ${cell(p?.terminalStateClass)} / ${cell(n?.terminalStateClass)} | ${cell(p?.seconds)} / ${cell(n?.seconds)} | ${money(p?.costUsd ?? null)} / ${money(n?.costUsd ?? null)} | ${count(p?.tokens?.total)} / ${count(n?.tokens?.total)} | ${fmtRatio(ratio(n?.tokens?.total ?? null, p?.tokens?.total ?? null))} |`);
  }
  out.push('');
  out.push('Tokens are input + output + cache creation + cache read of the session\'s result record. Token breakdown (POC / Node):');
  out.push('');
  out.push('| | Input | Output | Cache creation | Cache read |');
  out.push('|---|---|---|---|---|');
  const t = (s: StageSummary) => s.totalTokens;
  out.push(`| Total | ${count(t(c.poc).input)} / ${count(t(c.node).input)} | ${count(t(c.poc).output)} / ${count(t(c.node).output)} | ${count(t(c.poc).cacheCreation)} / ${count(t(c.node).cacheCreation)} | ${count(t(c.poc).cacheRead)} / ${count(t(c.node).cacheRead)} |`);
  out.push('');

  out.push('## Argument vectors');
  out.push('');
  const sources = new Set([...c.poc.builders, ...c.node.builders].map((b) => b.argvSource));
  for (const source of sources) out.push(`- **${source}**: ${ARGV_SOURCE_NOTE[source]}.`);
  out.push('- Judges: neither harness records a judge\'s argument list in real runs; judge argv parity is covered by the T1 stub goldens (M2).');
  out.push('- Compared after Tokeniser normalisation (`<run>`, `<workspace>`, `<harness>`, sessions named `<session:wp#attempt>`).');
  out.push('');
  out.push('| Session | Source POC / Node | Result | Differences |');
  out.push('|---|---|---|---|');
  for (const d of c.argvDiffs) out.push(`| ${cell(d.key)} | ${cell(d.pocSource)} / ${cell(d.nodeSource)} | ${d.status} | ${cell(d.differences.join('; ') || '-')} |`);
  out.push('');

  const textTable = (diffs: TextDiff[]) => {
    out.push('| File | Result | First differing line | Lines POC / Node | sha256/12 POC / Node |');
    out.push('|---|---|---|---|---|');
    for (const d of diffs) out.push(`| ${cell(d.file)} | ${d.status} | ${cell(d.line)} | ${cell(d.pocLines)} / ${cell(d.nodeLines)} | ${cell(d.pocHash)} / ${cell(d.nodeHash)} |`);
  };
  out.push('## Prompts (criterion 1)');
  out.push('');
  textTable(c.promptDiffs);
  out.push('');
  out.push('## Fix briefs and judge prompts (informational, not a criterion)');
  out.push('');
  if (c.infoDiffs.length === 0) out.push('None in either run.');
  else textTable(c.infoDiffs);
  out.push('');

  out.push('## Gates');
  out.push('');
  out.push('First pass is the first journal result of each gate before any fix pass (gates that run concurrently or after a failing gate may have none); final is the evidence `gate-*.json`.');
  out.push('');
  out.push('| Gate | First pass POC | First pass Node | Final POC | Final Node |');
  out.push('|---|---|---|---|---|');
  const gateNames = [...new Set([...Object.keys(c.poc.gatesFirstPass), ...Object.keys(c.node.gatesFirstPass), ...Object.keys(c.poc.gatesFinal), ...Object.keys(c.node.gatesFinal)])].sort();
  const first = (g: { passed: boolean; blockers: number } | undefined) => (g ? `${g.passed ? 'pass' : 'fail'}${g.blockers ? ` (${g.blockers} blocker)` : ''}` : '-');
  const final = (g: GateSummary | undefined) => (g ? `${g.passed ? 'pass' : 'fail'} (${g.findings} finding${g.findings === 1 ? '' : 's'}, ${g.blockers} blocker)` : '-');
  for (const gate of gateNames) {
    out.push(`| ${cell(gate)} | ${first(c.poc.gatesFirstPass[gate])} | ${first(c.node.gatesFirstPass[gate])} | ${final(c.poc.gatesFinal[gate])} | ${final(c.node.gatesFinal[gate])} |`);
  }
  out.push('');

  out.push('## Judges');
  out.push('');
  out.push('| Judge | POC (attempt, verdict, blockers) | Node (attempt, verdict, blockers) |');
  out.push('|---|---|---|');
  for (const kind of ['static', 'runtime']) {
    const show = (j: JudgeSummary | undefined) => (j ? `${j.attempt}, ${j.verdict}, ${j.blockers}` : '-');
    out.push(`| ${kind} | ${show(c.poc.judges.find((j) => j.kind === kind))} | ${show(c.node.judges.find((j) => j.kind === kind))} |`);
  }
  out.push('');

  out.push('## Declared differences that apply to real runs');
  out.push('');
  out.push('| Id | Effect on this comparison |');
  out.push('|---|---|');
  for (const [id, text] of knownDifferences(c)) out.push(`| ${id} | ${cell(scrub(text))} |`);
  out.push('');
  return out.join('\n');
}

// ---------------------------------------------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------------------------------------------

const USAGE =
  'usage: node tools/parity/compare-runs.ts --poc <pocRunDir> --poc-harness <root> --poc-workspace <ws> --node <nodeRunDir> [--node-harness <root>] --node-workspace <ws> --stage <stageId> --out <report.md>';

export async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: {
      poc: { type: 'string' },
      'poc-harness': { type: 'string' },
      'poc-workspace': { type: 'string' },
      node: { type: 'string' },
      'node-harness': { type: 'string' },
      'node-workspace': { type: 'string' },
      stage: { type: 'string' },
      out: { type: 'string' },
    },
  });
  if (!values.poc || !values['poc-harness'] || !values.node || !values.stage || !values.out) {
    console.error(USAGE);
    return 2;
  }
  // The Node harness is this repository unless named.
  const nodeHarness = values['node-harness'] ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  const poc = await summariseStage({ runDir: values.poc, harnessRoot: values['poc-harness'], workspaceDir: values['poc-workspace'] ?? null }, values.stage);
  const node = await summariseStage({ runDir: values.node, harnessRoot: nodeHarness, workspaceDir: values['node-workspace'] ?? null }, values.stage);
  const comparison = compareStages(poc, node);
  await mkdir(path.dirname(path.resolve(values.out)), { recursive: true });
  await writeFile(values.out, renderReport(comparison), 'utf8');
  for (const k of comparison.criteria) console.log(`${k.verdict}  ${k.id}. ${k.title}: ${scrub(k.detail)}`);
  console.log(`report: ${values.out}`);
  return comparison.criteria.every((k) => k.verdict === 'PASS') ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}
