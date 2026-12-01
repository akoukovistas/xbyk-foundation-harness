// The build: run folder, preflight, stage inputs, step 01, the stages, and the run's result and report. Port of the
// FromBuildResources and Resume paths of the POC's build.ps1 (URL ingest and source adapters are not part of this
// tool; a POC ingest run is one of its input sources).
//
// Everything a run produces lives under <runs root>/<runId>/: the stage inputs, the rendered prompts, every session's
// stdout, stderr, debug log and transcript, the gate results, the judge verdicts, the journal, build-result.json and
// BUILD-REPORT.md. The workspace is a separate git repository under the workspace root.
//
// Exit codes: 0 every stage green, 1 a stage is not green, 2 a harness error (the run stopped).
import { spawnSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { cp, mkdir, readdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { startHeartbeat, stopHeartbeat } from '../core/heartbeat.ts';
import { getJournalEvents, roundTripTimestamp, writeJournalEvent } from '../core/journal.ts';
import { getPropertyValue, psArray, psString, readJsonFile, writeJsonFile } from '../core/json.ts';
import { resolveRunsRoot } from '../core/runs-root.ts';
import { newRunId } from '../core/text.ts';
import { loadPackSet, PACKS_DIR, REPO_ROOT } from '../packs/loader.ts';
import type { Effort } from '../packs/types.ts';
import { buildReport } from '../report/build-report.ts';
import { addRevisionRoute } from '../spec/revision.ts';
import { readWorkspaceInfo, saveWorkspaceInfo } from '../workspace/info.ts';
import { resolveLatestXperienceVersion } from '../workspace/xperience.ts';
import { readWorkspaceSecret } from '../workspace/secrets.ts';
import { consoleLogger, loadWorkspaceSide, type Logger, type PipelineContext, type WorkspaceSide } from './context.ts';
import { journalSpentUsd } from './earlier.ts';
import { testEnvironment, type EnvironmentRecord, type Preflight } from './environment.ts';
import { runStagePipeline, type PipelineResult } from './pipeline.ts';
import type { StageRecord } from './stage.ts';

export const EXIT_CODES = { pass: 0, fail: 1, error: 2 } as const;

/** The POC build.ps1 default of -MaxRunBudgetUsd, which always overrode the manifest's own cap (see run options). */
export const DEFAULT_RUN_BUDGET_USD = 1200;

export interface BuildOptions {
  /** A fresh build from prepared stage inputs, or a resumed one in an existing workspace. */
  mode: 'build' | 'resume';
  /** One folder with stage-spec.json, or a folder of them. With resume: refreshes every stage not yet green. */
  buildResourcesPath?: string;
  /** resume: the workspace to continue. */
  workspacePath?: string;
  /** PascalCase project and content-type prefix. */
  projectName?: string;
  brand?: string;
  workspaceRoot?: string;
  licenseFile?: string;
  primaryLanguage?: string;
  /** Extra content languages; none means a languages stage is skipped. Decided by the owner, never by the harness. */
  languages?: string[];
  adminLanguage?: string;
  /** Owner-confirmed second channel (url, 'regional' or 'none'). */
  secondChannel?: string;
  sqlServer?: string;
  /** A fresh build: default the latest stable Kentico.Xperience.WebApp on NuGet. A resume: the workspace's own. */
  xperienceVersion?: string;
  templateVersion?: string;
  /** Run only these stage ids or numbers. */
  stages?: string[];
  /** resume with one green stage: the owner's brief for revising it. */
  reviseBriefPath?: string;
  useHttps?: boolean;
  includeAspire?: boolean;
  noJudge?: boolean;
  /** Run profile under packs/_profiles, e.g. 'dryrun'. */
  profile?: string;
  packsDir?: string;
  /** The Claude stub stands in for every session (0 USD). */
  dryRun?: boolean;
  model?: string;
  effort?: Effort;
  /** Overrides each stage's maxFixAttempts. */
  maxFixAttempts?: number;
  /**
   * The run's spending cap. Default: the pack set's run budget. (The POC's build.ps1 always passed its own default of
   * 1200 USD, so the dry-run manifest's 5 USD was never applied; pass 1200 to reproduce it.)
   */
  maxRunBudgetUsd?: number;
  idleTimeoutMinutes?: number;
  skipNpmInstall?: boolean;
  /** Report preflight problems instead of stopping. */
  ignorePreflight?: boolean;
  rateLimitRetries?: number;
  rateLimitBackoffMinutes?: number[];

  // Seams (tests, and future hosts of the harness).
  /** Where run folders are created; default resolveRunsRoot() (src/core/runs-root.ts). */
  runsRoot?: string;
  /**
   * The run id (folder name under the runs root) instead of a fresh <timestamp>-<slug>. kfb build --detach picks it
   * before launching so it can report the run folder at once. Ignored when a resume finds the workspace's run folder.
   */
  runId?: string;
  harnessRoot?: string;
  gateScriptRoot?: string;
  workspaceSide?: WorkspaceSide;
  preflight?: Preflight;
  log?: Logger;
  /** Finds the latest stable Xperience version (default: NuGet's flat-container index); tests pass a fixed one. */
  resolveXperienceVersion?: () => Promise<string>;
  sleep?: (ms: number) => Promise<void>;
  /** Write runs/<runId>/heartbeat.jsonl and hold a system-awake request; default true. */
  heartbeat?: boolean;
  claudeCommand?: string[];
}

export interface BuildResult {
  schemaVersion: 2;
  runId: string;
  projectName: string;
  brand: string;
  targetUrl: null;
  workspacePath: string | null;
  runPath: string;
  harnessCommit: string | null;
  claudeVersion: string | null;
  pluginVersions: unknown;
  dryRun: boolean;
  budget: { capUsd: number; spentUsd: number; exhausted: boolean };
  finalOutcome: 'pass' | 'fail' | 'error';
  failureReason: string | null;
  startedAtUtc: string;
  finishedAtUtc: string;
  stages: StageRecord[];
  environment: Record<string, unknown>;
}

export interface BuildOutcome {
  exitCode: 0 | 1 | 2;
  result: BuildResult;
  runDir: string;
  resultPath: string;
  reportPath: string;
}

const PROJECT_NAME = /^[A-Z][A-Za-z0-9]{1,20}$/;
/** A run id is a folder name: kept to characters that are safe in a path and a scheduled task name. */
export const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;

/** The default workspace root: C:\xbyk-builds on Windows (short paths), ~/xbyk-builds elsewhere. */
export function defaultWorkspaceRoot(): string {
  return process.platform === 'win32' ? 'C:\\xbyk-builds' : path.join(homedir(), 'xbyk-builds');
}

function isDirectory(dir: string): boolean {
  return existsSync(dir) && statSync(dir).isDirectory();
}

function isFile(file: string): boolean {
  return existsSync(file) && statSync(file).isFile();
}

/**
 * Copy-StageInput: copies a prepared stage-input set - one stage folder or a folder of them - into
 * <run>/stages/<stageId>/ and returns the stage ids copied. Stages in `keepStageIds` (green in the workspace) keep the
 * inputs they were built from.
 */
export async function copyStageInput(sourcePath: string, stagesRoot: string, keepStageIds: readonly string[] = [], log: Logger = consoleLogger): Promise<string[]> {
  const source = path.resolve(sourcePath);
  if (!isDirectory(source)) throw new Error(`Stage inputs not found: ${source}`);
  const sources = isFile(path.join(source, 'stage-spec.json'))
    ? [source]
    : (await readdir(source, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory() && isFile(path.join(source, entry.name, 'stage-spec.json')))
      .map((entry) => path.join(source, entry.name))
      .sort();
  if (sources.length === 0) throw new Error(`No stage-spec.json found in ${source} or any of its immediate subfolders.`);

  const copied: string[] = [];
  for (const folder of sources) {
    const spec = await readJsonFile(path.join(folder, 'stage-spec.json'));
    const stageId = psString(getPropertyValue(spec, 'stageId'));
    if (!stageId) throw new Error(`stage-spec.json in ${folder} has no stageId.`);
    if (keepStageIds.includes(stageId)) {
      log.info(`  ${stageId} is green in the workspace; its inputs are kept.`);
      continue;
    }
    const target = path.join(stagesRoot, stageId);
    await mkdir(target, { recursive: true });
    await cp(folder, target, { recursive: true, force: true });
    copied.push(stageId);
  }
  return copied;
}

/** `git tag --list 'stage-*-green'` in the workspace, as stage numbers. */
function greenStageNumbers(workspacePath: string): string[] {
  const run = spawnSync('git', ['-C', workspacePath, 'tag', '--list', 'stage-*-green'], { encoding: 'utf8', windowsHide: true });
  if (run.status !== 0 || !run.stdout) return [];
  return run.stdout.split(/\r?\n/).map((tag) => /^stage-(\d+)-green$/.exec(tag.trim())?.[1]).filter((n): n is string => Boolean(n));
}

function harnessCommit(harnessRoot: string): string | null {
  const run = spawnSync('git', ['-C', harnessRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8', windowsHide: true });
  return run.status === 0 ? run.stdout.trim() : null;
}

const stageNumberOf = (name: string) => name.split('-')[0];

/** runs/<runId>/run.json: who the run is for and the scope it was started with (D-15). */
export interface RunRecord {
  runId: string;
  targetUrl: null;
  sourcePath: null;
  adapter: string;
  projectName: string;
  brand: string;
  primaryLanguage: string;
  languages: string[];
  adminLanguage: string | null;
  xperienceVersion: string;
  dryRun: boolean;
  profile: string | null;
  /** The stages the build was asked for; null for every stage. */
  stages: string[] | null;
  secondChannel: string | null;
  /** The --max-fix-attempts override; null for each stage's own. */
  maxFixAttempts: number | null;
  /** The --max-run-budget-usd override; null for the pack set's cap. */
  maxRunBudgetUsd: number | null;
  createdAt: string;
  /** Every resume of the run, in order. */
  resumedAt?: string[];
}

/** The run.json of a run folder, or null when there is none or it cannot be read. */
export async function readRunRecord(runDir: string): Promise<Partial<RunRecord> | null> {
  const record = await readJsonFile(path.join(runDir, 'run.json')).catch(() => null);
  return record && typeof record === 'object' && !Array.isArray(record) ? (record as Partial<RunRecord>) : null;
}

export interface RunScope {
  /** The stages this call runs (undefined: every stage). */
  stages?: string[];
  /** The stages run.json keeps for the next resume: a revision's one stage is a one-off and does not replace them. */
  recordedStages?: string[];
  languages?: string[];
  secondChannel?: string;
  profile?: string;
  maxFixAttempts?: number;
  maxRunBudgetUsd?: number;
  /** The Claude stub stands in for every session. A resume keeps a recorded dry run unless --dry-run is given. */
  dryRun?: boolean;
  /** What came from the recorded run rather than this call, for the log. */
  fromRecord: string[];
}

/**
 * D-15: the scope of this call. A fresh build takes its options; a resume takes each option it was given and falls
 * back to what run.json recorded for the rest. A revision (--revise-brief) names its one stage explicitly.
 */
export function resolveRunScope(options: BuildOptions, previous: Partial<RunRecord> | null): RunScope {
  const fromRecord: string[] = [];
  const pick = <T>(given: T | undefined, recorded: T | undefined, label: string): T | undefined => {
    if (given !== undefined) return given;
    if (recorded === undefined) return undefined;
    fromRecord.push(label);
    return recorded;
  };
  const strings = (value: unknown) => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : undefined);
  const number = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);
  const text = (value: unknown) => (typeof value === 'string' && value ? value : undefined);
  const recordedStages = strings(previous?.stages);
  const stages = options.reviseBriefPath
    ? options.stages
    : pick(options.stages, recordedStages?.length ? recordedStages : undefined, `stages ${(recordedStages ?? []).join(', ')}`);
  return {
    stages,
    recordedStages: options.reviseBriefPath ? recordedStages : stages,
    languages: pick(options.languages, strings(previous?.languages), 'languages'),
    secondChannel: pick(options.secondChannel, text(previous?.secondChannel), 'second channel'),
    profile: pick(options.profile, text(previous?.profile), 'profile'),
    maxFixAttempts: pick(options.maxFixAttempts, number(previous?.maxFixAttempts), 'fix attempts'),
    maxRunBudgetUsd: pick(options.maxRunBudgetUsd, number(previous?.maxRunBudgetUsd), 'run budget'),
    // A dry-run workspace holds stub output; resuming it with real sessions would spend money on a fake site.
    dryRun: options.dryRun ?? (previous?.dryRun === true ? (fromRecord.push('dry run'), true) : undefined),
    fromRecord,
  };
}

/** build.ps1 -BuildResourcesPath / -Resume. Never throws for what the run did; a harness error is exit code 2. */
/**
 * The licence path: --license, else XBYK_LICENSE_FILE, else (a resume) the one the workspace was provisioned with, so a
 * shell without the variable (a scheduled task, a new terminal) can continue the run. Only the path is ever recorded.
 */
export function resolveLicenseFile(option: string | undefined, environment: string | undefined, workspaceInfo: Record<string, unknown> | null | undefined): string {
  return option || environment || (workspaceInfo?.licenseFile ? psString(workspaceInfo.licenseFile) : '');
}

export async function runBuild(options: BuildOptions): Promise<BuildOutcome> {
  const log = options.log ?? consoleLogger;
  const startedAt = new Date();
  const harnessRoot = options.harnessRoot ?? REPO_ROOT;
  const resume = options.mode === 'resume';
  if (options.reviseBriefPath && (options.stages ?? []).length !== 1) throw new Error('--revise-brief revises one green stage: pass exactly one --stage.');
  if (options.reviseBriefPath && !resume) throw new Error('--revise-brief works on an existing workspace: use kfb resume.');
  if (resume && !options.workspacePath) throw new Error('kfb resume needs the workspace path.');
  if (!resume && !options.buildResourcesPath) throw new Error('Pass --inputs: the prepared stage inputs to build from.');

  const workspaceInfo = resume ? await readWorkspaceInfo(path.resolve(options.workspacePath!)) : null;
  let projectName = options.projectName;
  if (!projectName) {
    if (workspaceInfo) projectName = psString(workspaceInfo.projectName);
    else throw new Error('Pass --project; it cannot be derived from these options.');
  }
  if (!PROJECT_NAME.test(projectName)) throw new Error(`--project '${projectName}' must be PascalCase, 2-21 letters or digits.`);

  let runDir: string | null = null;
  if (workspaceInfo) {
    const existing = psString(workspaceInfo.runPath);
    if (existing && isDirectory(existing)) runDir = path.resolve(existing);
  }
  if (!runDir) {
    if (options.runId !== undefined && !RUN_ID.test(options.runId)) throw new Error(`--run-id '${options.runId}' must be letters, digits, '.', '_' or '-' (at most 80).`);
    const runsRoot = resolveRunsRoot({ runsRoot: options.runsRoot }).path;
    runDir = path.join(runsRoot, options.runId ?? newRunId(projectName, startedAt));
    if (!resume && options.runId !== undefined && existsSync(path.join(runDir, 'run-journal.jsonl'))) {
      throw new Error(`run ${options.runId} already has a journal in ${runDir}; a new build needs a new run id.`);
    }
  }
  const runId = path.basename(runDir);
  await mkdir(runDir, { recursive: true });
  log.info(`Run ${runId} -> ${runDir}`);

  // D-15: a resume defaults to the scope the run recorded (a resume of a `--stage 02` build started stage 05 in R2);
  // an option given on this call wins and becomes the run's scope from here on.
  const previous = resume ? await readRunRecord(runDir) : null;
  const scope = resolveRunScope(options, previous);
  if (previous && scope.fromRecord.length > 0) log.info(`Resuming with the run's recorded ${scope.fromRecord.join(', ')}`);

  // A resumed run answers to the workspace it created, not to this call's defaults (portalsite build 2 resumed without
  // its languages, skipped stage 03 and rewrote run.json with none).
  let brand = options.brand;
  let primaryLanguage = options.primaryLanguage;
  let languages = scope.languages;
  let adminLanguage = options.adminLanguage;
  if (workspaceInfo) {
    if (brand === undefined && workspaceInfo.brand) brand = psString(workspaceInfo.brand);
    if (primaryLanguage === undefined && workspaceInfo.primaryLanguage) primaryLanguage = psString(workspaceInfo.primaryLanguage);
    if (languages === undefined && 'languages' in workspaceInfo) languages = psArray(workspaceInfo.languages).filter(Boolean).map(psString);
    if (adminLanguage === undefined && workspaceInfo.adminLanguage) adminLanguage = psString(workspaceInfo.adminLanguage);
  }
  brand ||= projectName;
  primaryLanguage ||= 'en-US';
  languages ??= [];
  if (!adminLanguage && languages.length > 0) adminLanguage = languages[0];
  const workspaceRoot = options.workspaceRoot ?? defaultWorkspaceRoot();
  const sqlServer = options.sqlServer ?? '(localdb)\\MSSQLLocalDB';
  // Always the latest release for a new workspace (31.10.0 brought the Management MCP's Form tools; a pinned 31.8.4 had
  // to be updated mid-run), never a silent fallback when NuGet cannot be reached. A resume keeps the workspace's own:
  // a stage that needs newer tooling updates it in place (stage.ts).
  let xperienceVersion = options.xperienceVersion ?? (workspaceInfo ? psString(workspaceInfo.xperienceVersion) : '');
  if (!xperienceVersion) {
    xperienceVersion = await (options.resolveXperienceVersion ?? (() => resolveLatestXperienceVersion()))();
    log.info(`Xperience by Kentico ${xperienceVersion} (the latest stable release on NuGet)`);
  }
  const licenseFile = resolveLicenseFile(options.licenseFile, process.env.XBYK_LICENSE_FILE, workspaceInfo);
  const dryRun = scope.dryRun ?? false;

  const parameterSet = resume ? 'Resume' : 'FromBuildResources';
  await writeJsonFile(path.join(runDir, 'run.json'), {
    runId,
    targetUrl: null,
    sourcePath: null,
    adapter: 'build-resources',
    projectName,
    brand,
    primaryLanguage,
    languages,
    adminLanguage: adminLanguage ?? null,
    xperienceVersion,
    dryRun,
    profile: scope.profile ?? null,
    // D-15: what a resume defaults to.
    stages: scope.recordedStages ?? null,
    secondChannel: scope.secondChannel ?? null,
    maxFixAttempts: scope.maxFixAttempts ?? null,
    maxRunBudgetUsd: scope.maxRunBudgetUsd ?? null,
    // A resume never moves the run's start; it adds when it resumed.
    createdAt: typeof previous?.createdAt === 'string' ? previous.createdAt : roundTripTimestamp(startedAt),
    ...(resume ? { resumedAt: [...(Array.isArray(previous?.resumedAt) ? previous.resumedAt : []), roundTripTimestamp(startedAt)] } : {}),
  } satisfies RunRecord);
  const spentBefore = resume ? journalSpentUsd(getJournalEvents(runDir)) : 0;
  writeJournalEvent(runDir, 'run-start', { data: { runId, projectName, dryRun, parameterSet } });
  if (options.heartbeat !== false) startHeartbeat(runDir, { label: runId });

  let finalOutcome: BuildResult['finalOutcome'] = 'error';
  let failureReason: string | null = null;
  let pipelineResult: PipelineResult | null = null;
  let environment: EnvironmentRecord | null = null;
  let workspacePath: string | null = null;
  let maxRunBudgetUsd = scope.maxRunBudgetUsd ?? DEFAULT_RUN_BUDGET_USD;
  let workspaceSide = options.workspaceSide ?? null;

  try {
    // ---------------------------------------------------------- 0 preflight ---
    log.info('\n=== Preflight');
    environment = await (options.preflight ?? testEnvironment)({
      licenseFile, sqlServer, xperienceVersion, workspaceRoot, dryRun, outPath: path.join(runDir, 'environment.json'),
      warnOnly: options.ignorePreflight, claudeCommand: options.claudeCommand, harnessRoot, log,
    });

    const packsDir = options.packsDir ?? PACKS_DIR;
    const packSet = await loadPackSet({ packsDir, profile: scope.profile });
    for (const warning of packSet.warnings) log.warn(warning);
    maxRunBudgetUsd = scope.maxRunBudgetUsd ?? packSet.maxRunBudgetUsd;
    workspaceSide ??= await loadWorkspaceSide();

    // ------------------------------------------------------- 1 stage inputs ---
    const stagesRoot = path.join(runDir, 'stages');
    await mkdir(stagesRoot, { recursive: true });
    if (options.buildResourcesPath) {
      log.info(`\n=== Stage inputs from ${options.buildResourcesPath}`);
      let greenStageIds: string[] = [];
      if (resume) {
        const greenNumbers = greenStageNumbers(path.resolve(options.workspacePath!));
        greenStageIds = (await readdir(stagesRoot, { withFileTypes: true })).filter((e) => e.isDirectory() && greenNumbers.includes(stageNumberOf(e.name))).map((e) => e.name);
        // The stage being revised takes the refreshed inputs (eventsite 04: card copy the extractor had missed).
        if (options.reviseBriefPath) {
          const revised = options.stages ?? [];
          greenStageIds = greenStageIds.filter((id) => !revised.includes(stageNumberOf(id)) && !revised.includes(id));
        }
      }
      const stageIds = await copyStageInput(options.buildResourcesPath, stagesRoot, greenStageIds, log);
      log.info(`  stages: ${stageIds.join(', ')}`);
    }
    if (options.reviseBriefPath) {
      // Pages the brief adds join the revised stage's route table and expected counts before any gate runs, whether
      // or not this resume brought new inputs (the POC skipped it without them: Kentico/xbyk-foundation-poc#9 item 7).
      // A route already in the spec is not added twice.
      const revised = options.stages ?? [];
      const folder = (await readdir(stagesRoot, { withFileTypes: true })).find((e) => e.isDirectory() && (revised.includes(stageNumberOf(e.name)) || revised.includes(e.name)));
      if (folder) {
        const added = await addRevisionRoute(path.join(stagesRoot, folder.name, 'stage-spec.json'), await readFile(options.reviseBriefPath, 'utf8'));
        if (added.length > 0) log.info(`  revision adds route(s): ${added.join(', ')}`);
      }
    }

    // ------------------------------------------------------------- 2 step 01 ---
    if (resume) {
      workspacePath = path.resolve(options.workspacePath!);
      log.info(`\n=== Resuming in ${workspacePath}`);
    } else {
      log.info('\n=== Step 01: foundation workspace');
      const stageFolders = (await readdir(stagesRoot, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name).sort();
      const firstBuildResources = stageFolders.length > 0 ? path.join(stagesRoot, stageFolders[0], 'build_resources') : undefined;
      // Prepared inputs carry the ingest's design-conventions skill beside their stage folders.
      const skill = path.join('agent-resources', 'design-conventions', 'SKILL.md');
      const inputsRoot = path.resolve(options.buildResourcesPath!);
      const designConventionsDir = [runDir, path.dirname(inputsRoot), inputsRoot].find((root) => isFile(path.join(root, skill)));
      const journaledBefore = getJournalEvents(runDir, { event: 'checkpoint', stageId: '01-foundation' }).length;
      const provisioned = await workspaceSide.provisionWorkspace({
        projectName, brand, workspaceRoot, runDir, licenseFile, sqlServer, xperienceVersion,
        templateVersion: options.templateVersion, primaryLanguage, designConventionsDir,
        useHttps: options.useHttps ?? false, includeAspire: options.includeAspire ?? false,
        skipNpmInstall: options.skipNpmInstall ?? false, dryRun, buildResourcesPath: firstBuildResources, harnessRoot,
        onProgress: (line) => log.info(line),
      });
      workspacePath = path.resolve(provisioned.workspacePath);
      if (getJournalEvents(runDir, { event: 'checkpoint', stageId: '01-foundation' }).length === journaledBefore) {
        // The workspace side left the journal to the pipeline (see contracts.ts).
        provisioned.downgrades.forEach((downgrade, index) => {
          writeJournalEvent(runDir!, 'downgrade', { stageId: '01-foundation', data: { number: index + 1, ...downgrade } });
        });
        writeJournalEvent(runDir, 'checkpoint', {
          stageId: '01-foundation',
          data: { outcome: 'green', workspacePath, tag: 'stage-01-green', downgrades: provisioned.downgrades.length },
        });
      }
    }

    // The workspace record carries what a resume needs to rebuild this call: the languages are not step 01's to know.
    const record = await readWorkspaceInfo(workspacePath);
    record.brand = brand;
    record.languages = [...languages];
    record.adminLanguage = adminLanguage ?? null;
    await saveWorkspaceInfo(workspacePath, record);

    // -------------------------------------------------------------- 3 stages ---
    log.info('\n=== Stages');
    const secret = await readWorkspaceSecret(workspacePath).catch(() => ({} as Record<string, unknown>));
    const ctx: PipelineContext = {
      runDir,
      workspacePath,
      workspaceInfo: record,
      managementApiSecret: psString(getPropertyValue(secret, 'ManagementApiSecret')),
      harnessRoot,
      gateScriptRoot: options.gateScriptRoot ?? harnessRoot,
      packSet,
      packsDir,
      profile: scope.profile,
      manifestLabel: scope.profile ? path.join(packsDir, '_profiles', `${scope.profile}.json`) : packsDir,
      dryRun,
      model: options.model,
      effort: options.effort,
      idleTimeoutMinutes: options.idleTimeoutMinutes ?? 20,
      rateLimitRetries: options.rateLimitRetries ?? 3,
      rateLimitBackoffMinutes: options.rateLimitBackoffMinutes ?? [5, 15, 30],
      noJudge: options.noJudge ?? false,
      licenseFile: licenseFile || undefined,
      workspaceSide,
      log,
      sleep: options.sleep ?? ((ms) => delay(ms)),
      // A resume carries what earlier invocations spent, so the run cap and the result cover the whole run.
      spent: { usd: spentBefore },
      claudeCommand: options.claudeCommand,
    };
    pipelineResult = await runStagePipeline(ctx, {
      stages: scope.stages,
      facts: { languages, adminLanguages: adminLanguage ? [adminLanguage] : [], secondChannel: scope.secondChannel ?? null },
      resume,
      reviseBriefPath: options.reviseBriefPath ? path.resolve(options.reviseBriefPath) : undefined,
      maxFixAttempts: scope.maxFixAttempts,
      maxRunBudgetUsd,
    });

    const failed = pipelineResult.stages.filter((s) => s.outcome === 'failed' || s.outcome === 'blocked');
    finalOutcome = failed.length === 0 ? 'pass' : 'fail';
    if (failed.length > 0) failureReason = `${failed.length} stage(s) did not go green: ${failed.map((s) => s.id).join(', ')}.`;
  } catch (error) {
    finalOutcome = 'error';
    failureReason = (error as Error).message;
    log.warn(`The run stopped: ${failureReason}`);
    writeJournalEvent(runDir, 'interrupted', { data: { reason: failureReason } });
  } finally {
    if (options.heartbeat !== false) stopHeartbeat();
    // An interrupted run must not leave the site holding its ports and its dll (the checkpoint stops it otherwise).
    if (workspacePath && workspaceSide && isFile(path.join(workspacePath, '.harness', 'site.pid'))) {
      try {
        await workspaceSide.site.stopSite(workspacePath);
      } catch (error) {
        log.warn(`Could not stop the workspace site after the run: ${(error as Error).message}`);
      }
    }
  }

  // -------------------------------------------------------------------- 4 result ---
  const spentUsd = pipelineResult?.spentUsd ?? 0;
  const result: BuildResult = {
    schemaVersion: 2,
    runId,
    projectName,
    brand,
    targetUrl: null,
    workspacePath,
    runPath: runDir,
    harnessCommit: harnessCommit(harnessRoot),
    claudeVersion: dryRun ? 'stub (--dry-run)' : (environment?.claude ?? null),
    pluginVersions: environment?.mcpServers ?? null,
    dryRun,
    budget: { capUsd: maxRunBudgetUsd, spentUsd, exhausted: maxRunBudgetUsd > 0 && spentUsd >= maxRunBudgetUsd },
    finalOutcome,
    failureReason,
    startedAtUtc: roundTripTimestamp(startedAt),
    finishedAtUtc: roundTripTimestamp(),
    stages: pipelineResult?.stages ?? [],
    environment: {
      machine: environment?.machine ?? null,
      dotnet: environment?.dotnetSdks ?? null,
      node: environment?.node ?? null,
      claude: environment?.claude ?? null,
      templates: environment?.templateVersion ?? null,
      xperience: (workspacePath ? await readWorkspaceInfo(workspacePath).then((info) => psString(info.xperienceVersion) || null).catch(() => null) : null) ?? xperienceVersion,
      os: environment?.os ?? null,
    },
  };
  const resultPath = await writeJsonFile(path.join(runDir, 'build-result.json'), result);
  const reportPath = await buildReport(resultPath, path.join(runDir, 'BUILD-REPORT.md'));
  // The build summary admin app: after any real run that took a stage green. It never changes the run's outcome.
  if (workspacePath && !dryRun && workspaceSide?.writeBuildSummary && result.stages.some((stage) => stage.outcome === 'green')) {
    try {
      const summary = await workspaceSide.writeBuildSummary({
        workspacePath, runDir, result: result as unknown as Record<string, unknown>,
        scope: { primaryLanguage, languages, secondChannel: scope.secondChannel ?? null, adminLanguage: adminLanguage ?? null },
        logDirectory: path.join(runDir, 'build-summary'), log: (line) => log.info(line),
      });
      if (summary.installed) log.info(`Build summary: in the admin under Development > Build summary${summary.commit ? ` (commit ${summary.commit.slice(0, 7)})` : ''}.`);
      else log.warn(`Build summary not added: ${summary.skipped}`);
    } catch (error) {
      log.warn(`Build summary not added: ${(error as Error).message}`);
    }
  }
  writeJournalEvent(runDir, 'run-end', { data: { outcome: finalOutcome, spentUsd, buildResult: resultPath } });

  log.info(`\nRun ${runId} finished: ${finalOutcome}`);
  log.info(`  workspace ${workspacePath}`);
  log.info(`  result    ${resultPath}`);
  log.info(`  report    ${reportPath}`);
  if (failureReason) log.info(`  reason    ${failureReason}`);
  const exitCode = finalOutcome === 'pass' ? EXIT_CODES.pass : finalOutcome === 'fail' ? EXIT_CODES.fail : EXIT_CODES.error;
  return { exitCode, result, runDir, resultPath, reportPath };
}
