// kfb build and kfb resume: the command-line face of src/pipeline/run.ts (the POC's build.ps1 with -BuildResourcesPath
// and -Resume). kfb build --brief <dir> is a thin resolution step in front of the same call: it checks the brief's
// readiness verdict and hash, then builds from <brief>/compiled/stages with the brief's project and scope as defaults.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { resolveBriefStages } from '../../brief/compile.ts';
import { loadBrief } from '../../brief/load.ts';
import type { Effort } from '../../packs/types.ts';
import { psString } from '../../core/json.ts';
import { resolveRunsRoot } from '../../core/runs-root.ts';
import { newRunId } from '../../core/text.ts';
import { RUN_ID, runBuild, type BuildOptions } from '../../pipeline/run.ts';
import { readWorkspaceInfo } from '../../workspace/info.ts';
import { DetachError, launchDetached, type DetachLauncher } from '../detach.ts';

const EFFORTS: readonly Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];

// Options both commands take.
const SHARED = {
  inputs: { type: 'string' },
  brief: { type: 'string' },
  project: { type: 'string' },
  brand: { type: 'string' },
  license: { type: 'string' },
  'workspace-root': { type: 'string' },
  'sql-server': { type: 'string' },
  'xperience-version': { type: 'string' },
  'template-version': { type: 'string' },
  'primary-language': { type: 'string' },
  languages: { type: 'string', multiple: true },
  'admin-language': { type: 'string' },
  'second-channel': { type: 'string' },
  stage: { type: 'string', multiple: true },
  profile: { type: 'string' },
  'dry-run': { type: 'boolean' },
  model: { type: 'string' },
  effort: { type: 'string' },
  'max-fix-attempts': { type: 'string' },
  'max-run-budget-usd': { type: 'string' },
  'idle-timeout-minutes': { type: 'string' },
  'no-judge': { type: 'boolean' },
  'use-https': { type: 'boolean' },
  'skip-npm-install': { type: 'boolean' },
  'ignore-preflight': { type: 'boolean' },
  'revise-brief': { type: 'string' },
  'runs-root': { type: 'string' },
  'run-id': { type: 'string' },
  detach: { type: 'boolean' },
  json: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
} as const;

export const BUILD_USAGE = `Usage:
  kfb build --inputs <stage inputs> --project <Name> [options]
  kfb build --brief <brief dir> [options]
  kfb resume <workspace> [--inputs <stage inputs>] [--stage <NN> --revise-brief <file>] [options]

  --inputs <path>              One folder with stage-spec.json, or a folder of them (a POC ingest run's stages)
  --brief <dir>                A ready foundation brief (kfb ready, kfb compile): builds <dir>/compiled/stages;
                               --project, --brand, --primary-language, --languages and --second-channel default
                               to the brief's project and the owner's confirmed scope
  --project <Name>             PascalCase project and content-type prefix (resume: from the workspace)
  --brand <name>               Customer-facing brand; default the project name
  --license <file>             Xperience licence file; default XBYK_LICENSE_FILE (a resume: then the one the
                               workspace was provisioned with)
  --workspace-root <dir>       Where workspaces are created (default C:\\xbyk-builds on Windows, ~/xbyk-builds elsewhere)
  --sql-server <instance>      Default (localdb)\\MSSQLLocalDB
  --xperience-version <v>      Default: the latest stable release on NuGet (a resume: the workspace's own);
                               the build stops when NuGet cannot be reached and no version is given
  --template-version <v>       Kentico.Xperience.Templates version
  --primary-language <c>       Default en-US
  --languages <c,c>            Extra content languages the owner confirmed (none: the languages stage is skipped)
  --admin-language <c>         Administration UI language; default the first extra language.
                               Stage 06 runs only when there is one
  --second-channel <v>         Owner-confirmed second channel: a URL, regional or none
  --stage <NN>                 Run only this stage (repeatable)
  --profile <id>               Run profile under packs/_profiles (e.g. dryrun)
  --dry-run                    The Claude stub stands in for every session (0 USD)
  --model <m>, --effort <e>    Override the stages' builder model and effort
  --max-fix-attempts <n>       Override each stage's fix attempts (0-10)
  --max-run-budget-usd <n>     Run spending cap; default the pack set's
  --idle-timeout-minutes <n>   Kill a session silent this long (default 20)
  --no-judge                   Gates only
  --use-https                  Serve the workspace over HTTPS
  --skip-npm-install           Skip npm install in step 01
  --ignore-preflight           Report preflight problems instead of stopping
  --revise-brief <file>        resume only, with one green --stage: the owner's revision brief
  --runs-root <dir>            Where run folders go. Default: KFB_RUNS_ROOT, else <tool>/runs in a git checkout of the
                               tool, else %LOCALAPPDATA%\\kfb\\runs (Windows) or $XDG_DATA_HOME|~/.local/share/kfb/runs
  --run-id <id>                Name the run folder (default <UTC timestamp>-<project slug>); --detach sets it
  --detach                     Start the command as a process that outlives this one and return at once (below)
  --json                       With --detach: print one JSON object on stdout instead of the human lines

Detached runs (--detach): the same command, with the same options, runs in a process outside the caller's process
tree - on Windows a one-shot scheduled task as the signed-in user (it gets the user's login environment plus the
caller's KFB_*, XBYK_*, CLAUDE_STUB_*, PATH and CI variables; the task is deleted once the command starts), elsewhere a
new session (setsid). It survives the agent session, tool call or terminal that started it. Its output goes to
<runDir>/detached/<command>-<stamp>.log, and <command>-<stamp>.json records pid, exit code and end time. The options
and the brief are checked first (a refusal starts nothing). Then it prints, with --json:
  { "schemaVersion": 1, "kind": "kfb-detach", "command": "build"|"resume", "runId", "runDir", "logPath",
    "recordPath", "pid", "launcherPid", "launcher": "scheduled-task"|"spawn", "taskName", "exitCode", "error" }
pid is the kfb process doing the work; "error" is null unless exitCode is not 0. Follow the run with
kfb status <runDir> [--json|--follow].
Detach exit codes: 0 started, 1 the brief refuses the build, 2 usage error or the child could not be started.

kfb resume defaults --stage, --languages, --second-channel, --profile, --max-fix-attempts and --max-run-budget-usd
to what the run recorded in run.json; an option given to the resume wins and is recorded for the next one. A resume
also keeps the run's --dry-run: a dry-run workspace is never resumed into real Claude sessions (there is no option to
turn it off), and --dry-run on the resume of a real run switches it to the stub.

Exit codes: 0 every stage green, 1 a stage is not green, 2 harness error.`;

function number(value: string | undefined, name: string, min: number, max: number): number | undefined {
  if (value === undefined) return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) throw new Error(`${name} must be a number from ${min} to ${max}, got '${value}'.`);
  return parsed;
}

/** Parses kfb build / kfb resume arguments into run options. Throws with a message on invalid input. */
export interface ParsedBuildArguments extends BuildOptions {
  help?: boolean;
  briefDir?: string;
  detach?: boolean;
  json?: boolean;
}

export function parseBuildArguments(mode: 'build' | 'resume', args: string[]): ParsedBuildArguments {
  const { values, positionals } = parseArgs({ args, options: SHARED, allowPositionals: mode === 'resume', strict: true });
  if (values.help) return { mode, help: true };
  if (mode === 'resume' && positionals.length !== 1) throw new Error('kfb resume takes exactly one workspace path.');
  if (mode === 'build' && values['revise-brief']) throw new Error('--revise-brief works on an existing workspace: use kfb resume.');
  if (values.brief !== undefined && mode === 'resume') throw new Error('--brief starts a new build: use kfb build --brief (kfb resume takes --inputs).');
  if (values.brief !== undefined && values.inputs !== undefined) throw new Error('pass --inputs or --brief, not both.');
  if (values.json && !values.detach) throw new Error('--json applies to --detach (a foreground run writes build-result.json; kfb status --json summarises any run).');
  if (values['run-id'] !== undefined && !RUN_ID.test(values['run-id'])) throw new Error(`--run-id '${values['run-id']}' must be letters, digits, '.', '_' or '-' (at most 80).`);
  if (values.effort !== undefined && !EFFORTS.includes(values.effort as Effort)) throw new Error(`--effort must be one of ${EFFORTS.join(', ')}.`);
  const maxFixAttempts = number(values['max-fix-attempts'], '--max-fix-attempts', 0, 10);
  if (maxFixAttempts !== undefined && !Number.isInteger(maxFixAttempts)) throw new Error('--max-fix-attempts must be a whole number.');
  const languages = values.languages?.flatMap((v) => v.split(',')).map((v) => v.trim()).filter(Boolean);
  return {
    mode,
    workspacePath: mode === 'resume' ? positionals[0] : undefined,
    buildResourcesPath: values.inputs,
    projectName: values.project,
    brand: values.brand,
    licenseFile: values.license,
    workspaceRoot: values['workspace-root'],
    sqlServer: values['sql-server'],
    xperienceVersion: values['xperience-version'],
    templateVersion: values['template-version'],
    primaryLanguage: values['primary-language'],
    languages,
    adminLanguage: values['admin-language'],
    secondChannel: values['second-channel'],
    stages: values.stage,
    profile: values.profile,
    // Undefined when not given: a resume then keeps the run's recorded mode (a dry-run workspace stays on the stub).
    dryRun: values['dry-run'],
    model: values.model,
    effort: values.effort as Effort | undefined,
    maxFixAttempts,
    maxRunBudgetUsd: number(values['max-run-budget-usd'], '--max-run-budget-usd', 0, 10000),
    idleTimeoutMinutes: number(values['idle-timeout-minutes'], '--idle-timeout-minutes', 0, 1440),
    noJudge: values['no-judge'] ?? false,
    useHttps: values['use-https'] ?? false,
    skipNpmInstall: values['skip-npm-install'] ?? false,
    ignorePreflight: values['ignore-preflight'] ?? false,
    reviseBriefPath: values['revise-brief'],
    runsRoot: values['runs-root'],
    runId: values['run-id'],
    ...(values.brief !== undefined ? { briefDir: values.brief } : {}),
    ...(values.detach ? { detach: true } : {}),
    ...(values.json ? { json: true } : {}),
  };
}

/**
 * kfb build --brief: refuses a brief whose readiness verdict is missing, stale or not ready, then points the build at
 * <brief>/compiled/stages. Options given on the command line win over the brief's.
 */
export async function resolveBriefBuildOptions(options: BuildOptions & { briefDir: string }): Promise<BuildOptions> {
  const { briefDir, ...rest } = options;
  const stagesDir = await resolveBriefStages(briefDir, { dryRun: rest.dryRun ?? false });
  const { manifest, scope } = await loadBrief(briefDir);
  let secondChannel = rest.secondChannel;
  if (secondChannel === undefined && scope) {
    if (scope.secondChannel.decision === 'detected') secondChannel = scope.secondChannel.url;
    else if (scope.secondChannel.decision === 'regional' || scope.secondChannel.decision === 'none' || scope.secondChannel.decision === 'brief') secondChannel = scope.secondChannel.decision;
  }
  return {
    ...rest,
    buildResourcesPath: stagesDir,
    projectName: rest.projectName ?? manifest.project.prefix,
    brand: rest.brand ?? manifest.project.brand,
    primaryLanguage: rest.primaryLanguage ?? manifest.project.primaryLanguage,
    languages: rest.languages ?? (scope?.languages.decision === 'confirmed' ? scope.languages.requested : []),
    secondChannel,
  };
}

/** What `kfb build|resume --detach --json` prints. schemaVersion changes only when a field changes meaning or goes away. */
export interface DetachOutput {
  schemaVersion: 1;
  kind: 'kfb-detach';
  command: 'build' | 'resume';
  runId: string | null;
  runDir: string | null;
  logPath: string | null;
  recordPath: string | null;
  pid: number | null;
  launcherPid: number | null;
  launcher: DetachLauncher | null;
  taskName: string | null;
  exitCode: 0 | 1 | 2;
  error: string | null;
}

/** Arguments the detached child gets: the caller's, minus --detach and --json, plus the run folder it must use. */
export function detachedChildArguments(mode: 'build' | 'resume', args: readonly string[], runsRoot: string, runId: string | null): string[] {
  const out: string[] = [mode];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--detach' || arg === '--json') continue;
    if (arg === '--runs-root' || arg === '--run-id') {
      i++;
      continue;
    }
    if (arg.startsWith('--runs-root=') || arg.startsWith('--run-id=')) continue;
    out.push(arg);
  }
  out.push('--runs-root', runsRoot);
  if (runId) out.push('--run-id', runId);
  return out;
}

/**
 * The run folder a detached build or resume will use, decided before it starts: a resume keeps the workspace's run
 * folder when it still exists; anything else gets --run-id or a fresh <timestamp>-<slug> under the runs root.
 */
export async function plannedRunDir(options: BuildOptions, now: Date = new Date()): Promise<{ runDir: string; runsRoot: string; runId: string; fresh: boolean }> {
  const runsRoot = resolveRunsRoot({ runsRoot: options.runsRoot }).path;
  let projectName = options.projectName;
  if (options.mode === 'resume') {
    const info = await readWorkspaceInfo(path.resolve(options.workspacePath!));
    const existing = psString(info.runPath);
    if (existing && existsSync(existing)) return { runDir: path.resolve(existing), runsRoot, runId: path.basename(existing), fresh: false };
    projectName ??= psString(info.projectName);
  } else if (!options.buildResourcesPath) {
    throw new Error('Pass --inputs or --brief: the prepared stage inputs to build from.');
  }
  if (!projectName) throw new Error('Pass --project; it cannot be derived from these options.');
  const runId = options.runId ?? newRunId(projectName, now);
  const runDir = path.join(runsRoot, runId);
  if (options.mode === 'build' && existsSync(path.join(runDir, 'run-journal.jsonl'))) throw new Error(`run ${runId} already has a journal in ${runDir}; a new build needs a new run id.`);
  return { runDir, runsRoot, runId, fresh: true };
}

function emptyDetachOutput(mode: 'build' | 'resume', exitCode: 0 | 1 | 2, error: string | null): DetachOutput {
  return {
    schemaVersion: 1, kind: 'kfb-detach', command: mode, runId: null, runDir: null, logPath: null, recordPath: null, pid: null,
    launcherPid: null, launcher: null, taskName: null, exitCode, error,
  };
}

function emitDetach(output: DetachOutput, json: boolean): number {
  if (json) console.log(JSON.stringify(output, null, 2));
  else if (output.error) console.error(`kfb ${output.command}: ${output.error}`);
  else {
    console.log(`Run ${output.runId} -> ${output.runDir}`);
    console.log(`  detached pid ${output.pid} (${output.launcher}${output.taskName ? `, task ${output.taskName}` : ''})`);
    console.log(`  log ${output.logPath}`);
    console.log(`Follow it: kfb status ${output.runDir} [--follow]`);
  }
  return output.exitCode;
}

async function detachCommand(mode: 'build' | 'resume', args: string[], options: BuildOptions, json: boolean): Promise<number> {
  let planned;
  try {
    planned = await plannedRunDir(options);
  } catch (error) {
    return emitDetach(emptyDetachOutput(mode, 2, (error as Error).message), json);
  }
  try {
    const started = await launchDetached({
      runDir: planned.runDir, label: mode, argv: detachedChildArguments(mode, args, planned.runsRoot, planned.fresh ? planned.runId : null),
    });
    return emitDetach({
      ...emptyDetachOutput(mode, 0, null), runId: planned.runId, runDir: planned.runDir, logPath: started.logPath, recordPath: started.recordPath,
      pid: started.pid, launcherPid: started.launcherPid, launcher: started.launcher, taskName: started.taskName,
    }, json);
  } catch (error) {
    if (!(error instanceof DetachError)) throw error;
    return emitDetach({ ...emptyDetachOutput(mode, 2, error.message), runId: planned.runId, runDir: planned.runDir }, json);
  }
}

/** kfb build / kfb resume: returns the run's exit code (0 green, 1 not green, 2 harness error); see BUILD_USAGE for --detach. */
export async function buildCommand(mode: 'build' | 'resume', args: string[]): Promise<number> {
  let options: ParsedBuildArguments;
  const detachJson = args.includes('--detach') && args.includes('--json');
  try {
    options = parseBuildArguments(mode, args);
  } catch (error) {
    if (detachJson) return emitDetach(emptyDetachOutput(mode, 2, (error as Error).message), true);
    console.error(`kfb ${mode}: ${(error as Error).message}\n\n${BUILD_USAGE}`);
    return 2;
  }
  if (options.help) {
    console.log(BUILD_USAGE);
    return 0;
  }
  const { detach = false, json = false } = options;
  if (options.briefDir !== undefined) {
    try {
      const { help: _help, detach: _detach, json: _json, ...rest } = options;
      options = await resolveBriefBuildOptions({ ...rest, briefDir: options.briefDir });
    } catch (error) {
      // The brief refuses the build (a missing, stale or not-ready verdict). A detached build documents this as 1.
      if (detach) return emitDetach(emptyDetachOutput(mode, 1, (error as Error).message), json);
      console.error(`kfb ${mode}: ${(error as Error).message}`);
      return 2;
    }
  }
  if (detach) return detachCommand(mode, args, options, json);
  try {
    return (await runBuild(options)).exitCode;
  } catch (error) {
    // Raised before a run folder existed (an invalid option or workspace); the run itself never throws.
    console.error(`kfb ${mode}: ${(error as Error).message}`);
    return 2;
  }
}
