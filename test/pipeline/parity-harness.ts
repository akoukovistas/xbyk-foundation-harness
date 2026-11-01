// Runs a parity scenario (parity/scenarios.json) through the Node pipeline with the Claude stub and a fake workspace
// side built from the scenario's POC golden, and normalises the run the way the golden was normalised.
import { readFile, rm } from 'node:fs/promises';
import path from 'node:path';

import { REPO_ROOT } from '../../src/packs/loader.ts';
import { silentLogger } from '../../src/pipeline/context.ts';
import { runBuild, type BuildOptions } from '../../src/pipeline/run.ts';
import { normaliseRun, type ParityRecord } from '../../tools/parity/normalise.ts';
import { fakeGateScriptRoot, fakeWorkspaceSide, tempRoot, type FakeGateRecord, type FakeWorkspace } from './fakes.ts';

export interface Scenario {
  id: string;
  summary: string;
  args: string[];
  env?: Record<string, string>;
  expectExit: number;
}

export async function loadScenarios(): Promise<Scenario[]> {
  return JSON.parse(await readFile(path.join(REPO_ROOT, 'parity', 'scenarios.json'), 'utf8')) as Scenario[];
}

export async function loadGolden(id: string): Promise<ParityRecord> {
  return JSON.parse(await readFile(path.join(REPO_ROOT, 'parity', 'goldens', `${id}.json`), 'utf8')) as ParityRecord;
}

const POC_DRYRUN_MANIFEST = 'scripts/stubs/stages.dryrun.psd1';

/**
 * The kfb build options equivalent to a scenario's build.ps1 arguments. build.ps1 always passed its own defaults of
 * -MaxFixAttempts (2) and -MaxRunBudgetUsd (1200) to the pipeline, whatever the manifest said, so they are passed here.
 */
export function buildOptionsFor(scenario: Scenario): Partial<BuildOptions> {
  const args = scenario.args;
  const value = (name: string) => {
    const index = args.indexOf(name);
    return index >= 0 ? args[index + 1] : undefined;
  };
  const manifest = value('-ManifestPath');
  if (manifest && manifest !== POC_DRYRUN_MANIFEST) throw new Error(`no pack profile maps ${manifest}`);
  const stage = value('-Stage');
  return {
    mode: 'build',
    dryRun: args.includes('-DryRun'),
    buildResourcesPath: path.join(REPO_ROOT, ...value('-BuildResourcesPath')!.split('/')),
    projectName: value('-ProjectName'),
    profile: manifest ? 'dryrun' : undefined,
    stages: stage ? [stage] : undefined,
    maxFixAttempts: Number(value('-MaxFixAttempts') ?? 2),
    maxRunBudgetUsd: 1200,
    skipNpmInstall: args.includes('-SkipNpmInstall'),
    // build.ps1's default when the goldens were recorded; kfb build now asks NuGet for the latest release.
    xperienceVersion: '31.8.4',
  };
}

// The evidence a gate blocker carried, recovered from the golden fix brief that quoted it.
function evidenceFromFixBrief(golden: ParityRecord, requirement: string): string | undefined {
  for (const [name, body] of Object.entries(golden.texts)) {
    if (!/FIX-BRIEF-\d+\.md$/.test(name)) continue;
    const start = body.indexOf(`- Requirement: ${requirement}\n`);
    if (start < 0) continue;
    const block = /Evidence it is not met:\n {2}```\n([\s\S]*?)\n {2}```/.exec(body.slice(start));
    if (block) return block[1].split('\n').map((line) => line.replace(/^ {2}/, '')).join('\n');
  }
  return undefined;
}

// The order a gate reported its findings in, from the judge prompt's gate table (the golden's gates section is sorted).
function findingOrder(golden: ParityRecord, gate: string): string[] | null {
  for (const [name, body] of Object.entries(golden.texts)) {
    if (!/judge-[a-z]+-\d+\.prompt\.md$/.test(name)) continue;
    const row = body.split('\n').find((line) => line.startsWith(`| ${gate} | `));
    if (!row) continue;
    const cell = row.split(' | ')[2].replace(/ \|$/, '');
    if (cell === '-') return [];
    return cell.split('; ').map((part) => part.replace(/^(blocker|minor): /, ''));
  }
  return null;
}

/** The gate results the golden recorded, in the order the gates reported their findings, with any evidence the briefs quote. */
export function gateRecordsFrom(golden: ParityRecord): Record<string, FakeGateRecord> {
  const records: Record<string, FakeGateRecord> = {};
  for (const gates of Object.values(golden.gates)) {
    for (const [gate, summary] of Object.entries(gates)) {
      let findings = summary.findings.map((f) => ({ requirement: String(f.requirement), severity: f.severity as 'blocker' | 'minor', evidence: undefined as string | undefined }));
      const order = findingOrder(golden, gate);
      if (order) findings = order.map((requirement) => findings.find((f) => f.requirement === requirement)!).filter(Boolean);
      for (const finding of findings) finding.evidence = evidenceFromFixBrief(golden, finding.requirement);
      records[gate] = { passed: Boolean(summary.passed), minor: Boolean(summary.minor), findings };
    }
  }
  return records;
}

/** The workspace's allow list and MCP servers, from the golden's first builder call. */
export function workspaceToolsFrom(golden: ParityRecord): { allowedTools: string[]; mcpServers: string[] } {
  const call = golden.claudeCalls.find((c) => c.role === 'builder');
  const match = call ? / --allowedTools (.*?) --add-dir /.exec(call.arguments) : null;
  const allowedTools = match ? match[1].split(' ') : [];
  const mcpServers = allowedTools.filter((t) => /^mcp__(xperience-management-mcp|kentico-feedback)$/.test(t)).map((t) => t.slice(5));
  return { allowedTools, mcpServers };
}

export interface ScenarioRun {
  record: ParityRecord;
  exitCode: number;
  runDir: string;
  workspaceDir: string | null;
  /** The fake workspace side the run used; a resume reuses it. */
  fake: FakeWorkspace;
  /** Resumes the run in its workspace (kfb resume) with the stub steered by `env`, and returns the new state. */
  resume: (extra?: Partial<BuildOptions>, env?: Record<string, string>) => Promise<ScenarioRun>;
  cleanup: () => Promise<void>;
}

async function withEnv<T>(env: Record<string, string | undefined>, action: () => Promise<T>): Promise<T> {
  const saved = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(env)) {
    saved.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return await action();
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

/** Runs one scenario and returns its normalised record; `gateOverrides` steers individual gates' verdicts. */
export async function runScenario(scenario: Scenario, extra: Partial<BuildOptions> = {}, gateOverrides: Record<string, FakeGateRecord> = {}): Promise<ScenarioRun> {
  const golden = await loadGolden(scenario.id);
  const root = await tempRoot('kfb-par-');
  // A gate the golden does not record passes; an override replaces the golden's answer.
  const gates = { ...gateRecordsFrom(golden), ...gateOverrides };
  const tools = workspaceToolsFrom(golden);
  const fake = fakeWorkspaceSide({
    root,
    gates,
    allowedTools: tools.allowedTools,
    mcpServers: tools.mcpServers,
    stepOneEvents: (golden.journal as Record<string, unknown>[]).filter((e) => e.stageId === '01-foundation'),
  });
  const gateResults = path.join(root, 'gates.json');
  await fake.writeGateResults(gateResults);
  const scriptRoot = await fakeGateScriptRoot(root, ['gates/static.mjs', 'gates/codegen.mjs', 'gates/e2e-lint.mjs', 'gates/ci-repo.mjs', 'gates/smoke.mjs', 'gates/design.mjs', 'gates/chrome.mjs']);
  const seams: Partial<BuildOptions> = {
    runsRoot: path.join(root, 'runs'),
    workspaceRoot: root,
    licenseFile: path.join(root, 'license.txt'),
    workspaceSide: fake.side,
    gateScriptRoot: scriptRoot,
    preflight: async () => ({
      checkedAt: '', machine: 'test', node: process.version, os: 'test', dotnetSdks: [], dotnetRuntimes: [], templateVersion: null,
      xperienceVersion: '31.8.4', npm: null, git: null, claude: 'stub (--dry-run)', mcpServers: {}, sqlServer: '', localDbInstances: [],
      licenseFile: null, workspaceRoot: root, freeDiskGb: null, checks: [],
    }),
    log: silentLogger,
    sleep: async () => {},
    heartbeat: false,
  };
  const cleanup = () => rm(root, { recursive: true, force: true });
  const baseEnv = { CLAUDE_STUB_MODE: undefined, CLAUDE_STUB_COST: undefined, KFB_FAKE_GATE_RESULTS: gateResults };

  const finish = async (options: BuildOptions, env: Record<string, string | undefined>): Promise<ScenarioRun> => {
    const outcome = await withEnv(env, () => runBuild(options));
    const workspaceDir = outcome.result.workspacePath;
    const record = await normaliseRun({ runDir: outcome.runDir, workspaceDir, harnessRoot: REPO_ROOT, exitCode: outcome.exitCode });
    return {
      record,
      exitCode: outcome.exitCode,
      runDir: outcome.runDir,
      workspaceDir,
      fake,
      cleanup,
      resume: (more = {}, resumeEnv = {}) => {
        if (!workspaceDir) throw new Error('the run has no workspace to resume');
        const profile = options.profile;
        return finish({ ...(seams as BuildOptions), mode: 'resume', workspacePath: workspaceDir, profile, dryRun: options.dryRun, maxRunBudgetUsd: 1200, ...more }, { ...baseEnv, ...resumeEnv });
      },
    };
  };
  return finish({ ...(buildOptionsFor(scenario) as BuildOptions), ...seams, ...extra }, { ...baseEnv, ...scenario.env });
}

/** Both records with path separators unified, so a record made on macOS compares with one made on Windows. */
export function portable<T>(value: T): T {
  return JSON.parse(JSON.stringify(value).replace(/\\\\/g, '/')) as T;
}
