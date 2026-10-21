// kfb build and kfb resume: the command-line face of src/pipeline/run.ts (the POC's build.ps1 with -BuildResourcesPath
// and -Resume). kfb build --brief <dir> is a thin resolution step in front of the same call: it checks the brief's
// readiness verdict and hash, then builds from <brief>/compiled/stages with the brief's project and scope as defaults.
import { parseArgs } from 'node:util';

import { resolveBriefStages } from '../../brief/compile.ts';
import { loadBrief } from '../../brief/load.ts';
import type { Effort } from '../../packs/types.ts';
import { runBuild, type BuildOptions } from '../../pipeline/run.ts';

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
  --license <file>             Xperience licence file; default XBYK_LICENSE_FILE
  --workspace-root <dir>       Where workspaces are created (default C:\\xbyk-builds on Windows, ~/xbyk-builds elsewhere)
  --sql-server <instance>      Default (localdb)\\MSSQLLocalDB
  --xperience-version <v>      Default 31.8.4
  --template-version <v>       Kentico.Xperience.Templates version
  --primary-language <c>       Default en-US
  --languages <c,c>            Extra content languages the owner confirmed (none: the languages stage is skipped)
  --admin-language <c>         Administration UI language; default the first extra language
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
export function parseBuildArguments(mode: 'build' | 'resume', args: string[]): BuildOptions & { help?: boolean; briefDir?: string } {
  const { values, positionals } = parseArgs({ args, options: SHARED, allowPositionals: mode === 'resume', strict: true });
  if (values.help) return { mode, help: true };
  if (mode === 'resume' && positionals.length !== 1) throw new Error('kfb resume takes exactly one workspace path.');
  if (mode === 'build' && values['revise-brief']) throw new Error('--revise-brief works on an existing workspace: use kfb resume.');
  if (values.brief !== undefined && mode === 'resume') throw new Error('--brief starts a new build: use kfb build --brief (kfb resume takes --inputs).');
  if (values.brief !== undefined && values.inputs !== undefined) throw new Error('pass --inputs or --brief, not both.');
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
    ...(values.brief !== undefined ? { briefDir: values.brief } : {}),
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

/** kfb build / kfb resume: returns the run's exit code (0 green, 1 not green, 2 harness error). */
export async function buildCommand(mode: 'build' | 'resume', args: string[]): Promise<number> {
  let options: BuildOptions & { help?: boolean; briefDir?: string };
  try {
    options = parseBuildArguments(mode, args);
  } catch (error) {
    console.error(`kfb ${mode}: ${(error as Error).message}\n\n${BUILD_USAGE}`);
    return 2;
  }
  if (options.help) {
    console.log(BUILD_USAGE);
    return 0;
  }
  if (options.briefDir !== undefined) {
    try {
      const { help: _help, ...rest } = options;
      options = await resolveBriefBuildOptions({ ...rest, briefDir: options.briefDir });
    } catch (error) {
      console.error(`kfb ${mode}: ${(error as Error).message}`);
      return 2;
    }
  }
  try {
    return (await runBuild(options)).exitCode;
  } catch (error) {
    // Raised before a run folder existed (an invalid option or workspace); the run itself never throws.
    console.error(`kfb ${mode}: ${(error as Error).message}`);
    return 2;
  }
}
