// What every part of the stage pipeline shares: the run, the workspace, the run-wide budget, the workspace side
// (provisioning, checkpoint, site, build-resources link, built-in gates) and the seams tests replace.
import { pathToFileURL } from 'node:url';
import path from 'node:path';

import type { Effort, PackSet } from '../packs/types.ts';
import { REPO_ROOT } from '../packs/loader.ts';
import type {
  GateContext, GateResult, LinkBuildResources, ProvisionWorkspace, RunBuiltinGate, SaveStageCheckpoint, SiteControl, UpdateXperienceVersion,
  WriteBuildSummary,
} from './contracts.ts';

/** The half of the harness src/workspace/** and src/gates/builtin/** implement (see contracts.ts). */
export interface WorkspaceSide {
  provisionWorkspace: ProvisionWorkspace;
  saveStageCheckpoint: SaveStageCheckpoint;
  site: SiteControl;
  linkBuildResources: LinkBuildResources;
  /** Runs the built-in gate `builtin` (mcp, build, unit, ci-store, boot, forms, e2e, a11y). */
  runBuiltinGate: (builtin: string, context: GateContext) => Promise<GateResult>;
  /**
   * Updates the workspace in place to at least `version` (a stage's minXperienceVersion) and commits it; `updated` is
   * false when it already is. Absent: stages never update the workspace (a faked side in tests).
   */
  updateXperienceVersion?: UpdateXperienceVersion;
  /** Adds or refreshes the build summary admin app after a run. Absent: no summary (a faked side in tests). */
  writeBuildSummary?: WriteBuildSummary;
}

export interface Logger {
  info: (message: string) => void;
  warn: (message: string) => void;
}

export const consoleLogger: Logger = {
  info: (message) => console.log(message),
  warn: (message) => console.warn(`WARNING: ${message}`),
};

export const silentLogger: Logger = { info: () => {}, warn: () => {} };

// Built from a variable so the type checker does not require modules the workspace side has not landed yet.
async function importWorkspaceModule(relative: string): Promise<Record<string, unknown>> {
  const url = pathToFileURL(path.join(REPO_ROOT, 'src', ...relative.split('/'))).href;
  return (await import(url)) as Record<string, unknown>;
}

function required<T>(module: Record<string, unknown>, name: string, file: string): T {
  if (typeof module[name] !== 'function' && typeof module[name] !== 'object') throw new Error(`${file} does not export ${name}`);
  return module[name] as T;
}

/**
 * The real workspace side, imported from the paths contracts.ts names. Loaded lazily, so a build whose workspace side
 * is faked (tests) never needs it.
 */
export async function loadWorkspaceSide(): Promise<WorkspaceSide> {
  const provision = await importWorkspaceModule('workspace/provision.ts');
  const checkpoint = await importWorkspaceModule('workspace/checkpoint.ts');
  const site = await importWorkspaceModule('workspace/site.ts');
  const buildResources = await importWorkspaceModule('workspace/build-resources.ts');
  const xperience = await importWorkspaceModule('workspace/xperience.ts');
  const buildSummary = await importWorkspaceModule('workspace/build-summary.ts');
  const siteControl: SiteControl = {
    startSite: required(site, 'startSite', 'src/workspace/site.ts'),
    stopSite: required(site, 'stopSite', 'src/workspace/site.ts'),
    restartSite: required(site, 'restartSite', 'src/workspace/site.ts'),
    getSiteStatus: required(site, 'getSiteStatus', 'src/workspace/site.ts'),
  };
  return {
    provisionWorkspace: required(provision, 'provisionWorkspace', 'src/workspace/provision.ts'),
    saveStageCheckpoint: required(checkpoint, 'saveStageCheckpoint', 'src/workspace/checkpoint.ts'),
    site: siteControl,
    linkBuildResources: required(buildResources, 'linkBuildResources', 'src/workspace/build-resources.ts'),
    updateXperienceVersion: required(xperience, 'updateXperienceVersion', 'src/workspace/xperience.ts'),
    writeBuildSummary: required(buildSummary, 'writeBuildSummary', 'src/workspace/build-summary.ts'),
    runBuiltinGate: async (builtin, context) => {
      const gates = required<Record<string, RunBuiltinGate>>(await importWorkspaceModule('gates/builtin/index.ts'), 'BUILTIN_GATES', 'src/gates/builtin/index.ts');
      const run = Object.hasOwn(gates, builtin) ? gates[builtin] : undefined;
      if (!run) throw new Error(`The pack set maps a gate to the built-in '${builtin}', which src/gates/builtin does not define.`);
      return run(context);
    },
  };
}

/** Run-wide state and settings every stage, work package, gate and judge reads. */
export interface PipelineContext {
  runDir: string;
  workspacePath: string;
  workspaceInfo: Record<string, unknown>;
  /** MANAGEMENT_API_SECRET for builders and gates; never logged. */
  managementApiSecret: string;
  /** Root of this repository: agent-resources, the shared judge templates, the gate scripts. */
  harnessRoot: string;
  /** Where node gate scripts (`gates/<id>.mjs`) resolve; default the harness root. */
  gateScriptRoot: string;
  packSet: PackSet;
  /** Where packSet was loaded from and with which profile; written to .harness/current-stage.json for `kfb gate`. */
  packsDir?: string;
  profile?: string;
  /** What the journal's stage-start `manifest` names: the pack folder or the profile file. */
  manifestLabel: string;
  dryRun: boolean;
  /** Overrides the stage's builder model / effort. */
  model?: string;
  effort?: Effort;
  idleTimeoutMinutes: number;
  /** Retries of a package that ended in a rate limit, an API error, a timeout or a lost resume. */
  rateLimitRetries: number;
  rateLimitBackoffMinutes: number[];
  noJudge: boolean;
  licenseFile?: string;
  workspaceSide: WorkspaceSide;
  log: Logger;
  /** The backoff wait; tests pass one that returns at once. */
  sleep: (ms: number) => Promise<void>;
  /** The run's spend so far (POC $script:spentUsd). */
  spent: { usd: number };
  /** Stands in for `claude` (tests); default the stub for a dry run, else the CLI. */
  claudeCommand?: readonly string[];
}
