// The build summary in the Xperience administration: after a build, the harness adds a small admin app to the
// workspace (<Project>.BuildSummary, agent-resources/build-summary) and rewrites its build-summary.json, which the app
// shows with a live inventory of the site (pages, content types, templates, widgets, items, forms) linking into the
// admin. Deterministic, no model cost. The client bundle depends on the Xperience version, so it is built once per
// version with npm and cached under the harness (.cache/build-summary/<version>/dist).
import { existsSync } from 'node:fs';
import { cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { psString } from '../core/json.ts';
import { runNative, type RunNativeResult } from '../core/proc.ts';
import { getTailText } from '../core/text.ts';
import { scanStagedDiff } from './git.ts';
import { readWorkspaceInfo } from './info.ts';
import { copyTemplateFile, HARNESS_ROOT } from './provision.ts';
import { readWorkspaceSecret } from './secrets.ts';

export const SUMMARY_TEMPLATES = path.join(HARNESS_ROOT, 'agent-resources', 'build-summary');
export const SUMMARY_FILE = 'build-summary.json';

/** The shape the admin page reads (Client/src/BuildSummaryTemplate.tsx). */
export interface BuildSummaryData {
  schemaVersion: 1;
  project: string;
  brand: string;
  runId: string;
  finishedAt: string;
  outcome: string;
  xperienceVersion: string | null;
  harnessCommit: string | null;
  costUsd: number;
  capUsd: number;
  minutes: number;
  sourceUrl: string | null;
  scope: { primaryLanguage: string; languages: string[]; secondChannel: string | null; adminLanguage: string | null };
  stages: {
    id: string; title: string; outcome: string; reason: string | null; earlier: boolean; fixAttempts: number | null;
    costUsd: number | null; minutes: number | null; gates: { gate: string; passed: boolean; advisory: boolean }[];
    commit: string | null; tag: string | null;
  }[];
  routes: { stageId: string; path: string; title: string; sourceUrl: string | null; pageType: string | null; template: string | null; language: string }[];
  report: string | null;
}

const asRecord = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' ? value as Record<string, unknown> : {});
const asNumberOrNull = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const asStringOrNull = (value: unknown): string | null => (typeof value === 'string' && value.length > 0 ? value : null);

/** '02-brochure_site' -> 'Brochure site'. */
export function stageTitle(stageId: string): string {
  const slug = stageId.replace(/^\d+-/, '').replace(/[_-]+/g, ' ').trim();
  return slug ? slug[0].toUpperCase() + slug.slice(1) : stageId;
}

export interface SummaryInput {
  /** build-result.json. */
  result: Record<string, unknown>;
  /** Each green or attempted stage's compiled spec (stage-spec.json), by stage id: its routes are what was brought over. */
  specs: Record<string, Record<string, unknown>>;
  scope: BuildSummaryData['scope'];
  report: string | null;
}

/** build-summary.json from the run's result, its stage specs and its report. */
export function buildSummaryData(input: SummaryInput): BuildSummaryData {
  const { result } = input;
  const budget = asRecord(result.budget);
  const stages = (Array.isArray(result.stages) ? result.stages : []).map(asRecord);
  const routes: BuildSummaryData['routes'] = [];
  // Every later stage's spec repeats the routes it inherits: a page belongs to the first green stage that has it.
  const seen = new Set<string>();
  let sourceUrl: string | null = null;
  for (const stage of stages) {
    const id = String(stage.id ?? '');
    if (stage.outcome !== 'green') continue;
    const spec = input.specs[id];
    if (!spec) continue;
    sourceUrl ??= asStringOrNull(spec.sourceUrl);
    for (const route of (Array.isArray(spec.routes) ? spec.routes : []).map(asRecord)) {
      for (const [language, variant] of Object.entries(asRecord(route.variants)).map(([k, v]) => [k, asRecord(v)] as const)) {
        if (typeof variant.path !== 'string' || seen.has(`${language} ${variant.path}`)) continue;
        seen.add(`${language} ${variant.path}`);
        routes.push({
          stageId: id, path: variant.path, title: String(variant.title ?? route.routeKey ?? variant.path),
          sourceUrl: asStringOrNull(variant.sourceUrl), pageType: asStringOrNull(route.pageType), template: asStringOrNull(route.template), language,
        });
      }
    }
  }
  const environment = asRecord(result.environment);
  return {
    schemaVersion: 1,
    project: String(result.projectName ?? ''),
    brand: String(result.brand ?? result.projectName ?? ''),
    runId: String(result.runId ?? ''),
    finishedAt: String(result.finishedAtUtc ?? ''),
    outcome: String(result.finalOutcome ?? ''),
    xperienceVersion: asStringOrNull(environment.xperience),
    harnessCommit: asStringOrNull(result.harnessCommit),
    costUsd: asNumberOrNull(budget.spentUsd) ?? 0,
    capUsd: asNumberOrNull(budget.capUsd) ?? 0,
    minutes: Math.round(stages.reduce((sum, s) => sum + (asNumberOrNull(s.stageSeconds) ?? 0), 0) / 6) / 10,
    sourceUrl,
    scope: input.scope,
    stages: stages.map((stage) => ({
      id: String(stage.id ?? ''),
      title: stageTitle(String(stage.id ?? '')),
      outcome: String(stage.outcome ?? ''),
      reason: asStringOrNull(stage.reason),
      earlier: stage.earlier === true,
      fixAttempts: asNumberOrNull(stage.fixAttempts),
      costUsd: asNumberOrNull(stage.costUsd),
      minutes: asNumberOrNull(stage.stageSeconds) === null ? null : Math.round((stage.stageSeconds as number) / 6) / 10,
      gates: (Array.isArray(stage.gateResults) ? stage.gateResults : []).map(asRecord).filter((g) => typeof g.gate === 'string')
        .map((g) => ({ gate: g.gate as string, passed: g.passed === true, advisory: g.minor === true })),
      commit: asStringOrNull(stage.commit),
      tag: asStringOrNull(stage.tag),
    })),
    routes,
    report: input.report,
  };
}

export interface InstallSummaryOptions {
  workspacePath: string;
  data: BuildSummaryData;
  /** Where the step's logs go. */
  logDirectory: string;
  /** Stands in for runNative (tests). */
  run?: (command: string, args: string[], options: { cwd: string; logFile: string; timeoutMs?: number }) => Promise<RunNativeResult>;
  /** Where client bundles are cached per Xperience version; default <harness>/.cache/build-summary. */
  cacheDir?: string;
  log?: (line: string) => void;
}

export interface InstallSummaryResult {
  installed: boolean;
  projectPath: string;
  commit: string | null;
  /** Why it was left out (the workspace is never left changed when it was). */
  skipped?: string;
}

/**
 * Adds or refreshes <Project>.BuildSummary in the workspace and commits it. Never breaks the build: when the client
 * bundle can't be built or the solution doesn't build with the summary, every change is undone and `skipped` says why.
 */
export async function installBuildSummary(options: InstallSummaryOptions): Promise<InstallSummaryResult> {
  const workspacePath = path.resolve(options.workspacePath);
  const info = await readWorkspaceInfo(workspacePath);
  const projectName = options.data.project || psString(info.projectName);
  const xperienceVersion = options.data.xperienceVersion || psString(info.xperienceVersion);
  const solution = psString(info.solutionPath);
  const webProject = psString(info.projectPath);
  const summaryProject = `${projectName}.BuildSummary`;
  const projectPath = path.join(workspacePath, summaryProject);
  const log = options.log ?? (() => {});
  const run = options.run ?? ((command, args, runOptions) => runNative(command, args, { timeoutMs: 20 * 60_000, ...runOptions }));
  const step = async (name: string, command: string, args: string[], cwd: string) => {
    const logFile = path.join(options.logDirectory, `build-summary-${name}.log`);
    const result = await run(command, args, { cwd, logFile });
    if (result.exitCode !== 0) throw new Error(`'${command} ${args.join(' ')}' failed (exit ${result.exitCode}); see ${logFile}.\n${await getTailText(logFile, 15)}`);
    return result;
  };
  if (!xperienceVersion || !solution || !webProject) {
    return { installed: false, projectPath, commit: null, skipped: 'workspace-info.json lacks the Xperience version, solution or web project' };
  }

  // 1. The client bundle for this Xperience version, built once and cached.
  let dist: string;
  try {
    dist = await clientBundle(xperienceVersion, options.cacheDir ?? path.join(HARNESS_ROOT, '.cache', 'build-summary'), step, log);
  } catch (error) {
    return { installed: false, projectPath, commit: null, skipped: `the admin client bundle could not be built: ${(error as Error).message}` };
  }

  // workspace-info records the web project's folder (Acme.Web), and its .csproj is named after it.
  const webCsproj = webProject.endsWith('.csproj') ? path.join(workspacePath, webProject) : path.join(workspacePath, webProject, `${path.basename(webProject)}.csproj`);
  const solutionPath = path.join(workspacePath, solution);
  const touched = [summaryProject, solution, path.relative(workspacePath, webCsproj)];
  const before = new Map<string, string>();
  for (const file of [solutionPath, webCsproj]) before.set(file, await readFile(file, 'utf8'));
  const existed = existsSync(projectPath);
  const undo = async () => {
    for (const [file, text] of before) await writeFile(file, text, 'utf8');
    if (!existed) await rm(projectPath, { recursive: true, force: true });
    else await run('git', ['checkout', '--', summaryProject], { cwd: workspacePath, logFile: path.join(options.logDirectory, 'build-summary-undo.log') });
  };

  try {
    // 2. The project: harness-owned files, rewritten every time so a newer harness's version reaches the workspace.
    const values = { PROJECT_NAME: projectName, XPERIENCE_VERSION: xperienceVersion, TARGET_FRAMEWORK: await targetFramework(webCsproj) };
    await mkdir(path.join(projectPath, 'Client', 'src'), { recursive: true });
    await copyTemplateFile(path.join(SUMMARY_TEMPLATES, 'BuildSummary.csproj.template'), path.join(projectPath, `${summaryProject}.csproj`), values);
    for (const name of ['BuildSummaryModule', 'BuildSummaryPage', 'BuildSummaryInventory']) {
      await copyTemplateFile(path.join(SUMMARY_TEMPLATES, `${name}.cs.template`), path.join(projectPath, `${name}.cs`), values);
    }
    await copyTemplateFile(path.join(SUMMARY_TEMPLATES, 'README.md.template'), path.join(projectPath, 'README.md'), values);
    await copyTemplateFile(path.join(SUMMARY_TEMPLATES, 'Client', 'package.json.template'), path.join(projectPath, 'Client', 'package.json'), values);
    for (const file of ['babel.config.json', 'tsconfig.json', 'webpack.config.js', path.join('src', 'entry.tsx'), path.join('src', 'BuildSummaryTemplate.tsx')]) {
      await cp(path.join(SUMMARY_TEMPLATES, 'Client', file), path.join(projectPath, 'Client', file));
    }
    await rm(path.join(projectPath, 'Client', 'dist'), { recursive: true, force: true });
    await cp(dist, path.join(projectPath, 'Client', 'dist'), { recursive: true });
    await writeFile(path.join(projectPath, SUMMARY_FILE), `${JSON.stringify(options.data, null, 2)}\n`, 'utf8');

    // 3. In the solution, and referenced by the web project so the admin loads it.
    await writeFile(solutionPath, addSolutionProject(before.get(solutionPath)!, `${summaryProject}/${summaryProject}.csproj`), 'utf8');
    await writeFile(webCsproj, addProjectReference(before.get(webCsproj)!, path.relative(path.dirname(webCsproj), path.join(projectPath, `${summaryProject}.csproj`))), 'utf8');

    // 4. It must build with the rest.
    log(`  build summary: dotnet build ${solution}`);
    await step('build', 'dotnet', ['build', solution], workspacePath);
  } catch (error) {
    await undo();
    return { installed: false, projectPath, commit: null, skipped: `the solution did not build with it, so it was taken out again: ${(error as Error).message}` };
  }

  // 5. One commit, after the same secret scan as every other harness commit.
  const git = (args: string[]) => run('git', args, { cwd: workspacePath, logFile: path.join(options.logDirectory, 'build-summary-git.log') });
  await git(['add', '--', ...touched]);
  const secret = await readWorkspaceSecret(workspacePath).catch(() => ({} as Record<string, unknown>));
  const leaks = await scanStagedDiff(workspacePath, {
    adminPassword: psString(secret.AdminPassword), hashStringSalt: psString(secret.HashStringSalt), managementApiSecret: psString(secret.ManagementApiSecret),
  }, psString(info.licenseFile) || undefined);
  if (leaks.length > 0) {
    await git(['reset', '-q', '--', ...touched]);
    await undo();
    return { installed: false, projectPath, commit: null, skipped: `the staged summary carried generated secrets (${leaks.join('; ')})` };
  }
  const staged = await git(['diff', '--cached', '--quiet']);
  if (staged.exitCode === 0) return { installed: true, projectPath, commit: null };
  const commit = await git(['commit', '-q', '-m', `Build summary for run ${options.data.runId}`]);
  if (commit.exitCode !== 0) return { installed: true, projectPath, commit: null, skipped: 'git commit failed; the summary is in the working tree' };
  return { installed: true, projectPath, commit: (await git(['rev-parse', 'HEAD'])).stdout.trim() };
}

/** The WriteBuildSummary contract: the summary data from the run folder, installed and committed. */
export async function writeBuildSummary(options: {
  workspacePath: string; runDir: string; result: Record<string, unknown>; scope: BuildSummaryData['scope']; logDirectory: string; log?: (line: string) => void;
}): Promise<InstallSummaryResult> {
  const specs: Record<string, Record<string, unknown>> = {};
  for (const stage of (Array.isArray(options.result.stages) ? options.result.stages : []) as { id?: unknown }[]) {
    if (typeof stage.id !== 'string') continue;
    try {
      specs[stage.id] = JSON.parse((await readFile(path.join(options.runDir, 'stages', stage.id, 'stage-spec.json'), 'utf8')).replace(/^﻿/, ''));
    } catch {
      // A stage with no spec brings no routes.
    }
  }
  const report = await readFile(path.join(options.runDir, 'BUILD-REPORT.md'), 'utf8').catch(() => null);
  const data = buildSummaryData({ result: options.result, specs, scope: options.scope, report });
  return installBuildSummary({ workspacePath: options.workspacePath, data, logDirectory: options.logDirectory, log: options.log });
}

type Step = (name: string, command: string, args: string[], cwd: string) => Promise<RunNativeResult>;

/** <cache>/<version>/dist, built from the client sources with npm the first time a version is asked for. */
async function clientBundle(xperienceVersion: string, cacheDir: string, step: Step, log: (line: string) => void): Promise<string> {
  const root = path.join(cacheDir, xperienceVersion);
  const dist = path.join(root, 'dist');
  const marker = path.join(root, 'sources.json');
  const sources = await clientSourceStamp();
  if (existsSync(dist) && existsSync(marker) && (await readFile(marker, 'utf8')) === sources && (await readdir(dist)).length > 0) return dist;
  log(`  build summary: building the admin client for Xperience ${xperienceVersion} (once per version)`);
  await rm(root, { recursive: true, force: true });
  await mkdir(path.join(root, 'src'), { recursive: true });
  await copyTemplateFile(path.join(SUMMARY_TEMPLATES, 'Client', 'package.json.template'), path.join(root, 'package.json'), { XPERIENCE_VERSION: xperienceVersion });
  for (const file of ['babel.config.json', 'tsconfig.json', 'webpack.config.js', path.join('src', 'entry.tsx'), path.join('src', 'BuildSummaryTemplate.tsx')]) {
    await cp(path.join(SUMMARY_TEMPLATES, 'Client', file), path.join(root, file));
  }
  await step('npm-install', 'npm', ['install', '--no-audit', '--no-fund'], root);
  await step('npm-build', 'npm', ['run', 'build'], root);
  if (!existsSync(dist) || (await readdir(dist)).length === 0) throw new Error(`npm run build left no files in ${dist}`);
  await writeFile(marker, sources, 'utf8');
  return dist;
}

/** The client sources as one string, so a changed template rebuilds the cached bundle. */
async function clientSourceStamp(): Promise<string> {
  const parts: string[] = [];
  for (const file of ['package.json.template', 'babel.config.json', 'tsconfig.json', 'webpack.config.js', path.join('src', 'entry.tsx'), path.join('src', 'BuildSummaryTemplate.tsx')]) {
    parts.push(await readFile(path.join(SUMMARY_TEMPLATES, 'Client', file), 'utf8'));
  }
  return JSON.stringify(parts);
}

async function targetFramework(csprojPath: string): Promise<string> {
  const match = /<TargetFramework[^>]*>([^<]+)<\/TargetFramework>/.exec(await readFile(csprojPath, 'utf8'));
  return match ? match[1].trim() : 'net10.0';
}

/** A .slnx with the project in it (unchanged when it already is). */
export function addSolutionProject(slnx: string, projectPath: string): string {
  if (slnx.includes(`Path="${projectPath}"`)) return slnx;
  const eol = slnx.includes('\r\n') ? '\r\n' : '\n';
  return slnx.replace(/(\r?\n)?<\/Solution>/, `${eol}  <Project Path="${projectPath}" />${eol}</Solution>`);
}

/** A .csproj with a ProjectReference to `reference` (unchanged when it already has one). */
export function addProjectReference(csproj: string, reference: string): string {
  const include = reference.split(path.sep).join('\\');
  if (csproj.includes(`Include="${include}"`)) return csproj;
  const eol = csproj.includes('\r\n') ? '\r\n' : '\n';
  return csproj.replace(/(\r?\n)?<\/Project>\s*$/, `${eol}  <ItemGroup>${eol}    <ProjectReference Include="${include}" />${eol}  </ItemGroup>${eol}</Project>${eol}`);
}
