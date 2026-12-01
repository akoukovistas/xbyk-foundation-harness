// The seam between the stage pipeline (src/pipeline/**, src/cli/commands/build.ts) and the workspace side
// (src/workspace/**, src/gates/builtin/**, workspace-tools/**). Each side implements its half against these shapes, so
// the two can be built and tested separately. Add optional fields freely; rename or remove only with both sides.
//
// POC equivalents: provisionWorkspace = scripts/New-FoundationWorkspace.ps1, saveStageCheckpoint =
// scripts/Save-StageCheckpoint.ps1, runBuiltinGate = the gates.psm1 functions dispatched by Invoke-StageGate.ps1, the
// SiteControl functions = scripts/modules/site.psm1.
import type { GateDefinition } from '../packs/types.ts';

// ---------------------------------------------------------------- step 01 ---

/** Implemented by src/workspace/provision.ts as `provisionWorkspace`. */
export interface ProvisionOptions {
  projectName: string;
  brand: string;
  workspaceRoot: string;
  runDir: string;
  licenseFile: string;
  sqlServer: string;
  xperienceVersion: string;
  templateVersion?: string;
  primaryLanguage: string;
  /** Folder holding agent-resources/design-conventions/SKILL.md, if ingest produced one. */
  designConventionsDir?: string;
  useHttps: boolean;
  includeAspire: boolean;
  skipNpmInstall: boolean;
  /** Dry run: the Claude stub stands in for every session; provisioning itself is still real. */
  dryRun: boolean;
  /** The first stage's inputs (runs/<runId>/stages/<first>/build_resources), linked at step 01 as the POC did. */
  buildResourcesPath?: string;
  /** Content type prefix; defaults to the project name. */
  prefix?: string;
  /** Skip `npx playwright install chromium` after npm install. */
  skipPlaywrightBrowser?: boolean;
  /** Journal the downgrade events and the step-01 checkpoint into runDir as they happen, as the POC did. Default true. */
  journal?: boolean;
  /** Harness repository root (agent-resources/, workspace-info.json's harnessRoot); defaults to this repository. */
  harnessRoot?: string;
  /** Progress lines (the POC's `=== <step>` headers); default none. */
  onProgress?: (line: string) => void;
}

export interface ProvisionResult {
  workspacePath: string;
  /** Capability downgrades the run must journal (POC `downgrade` events), e.g. a fallback design-conventions skill. */
  downgrades: { capability: string; reason: string; consequence: string }[];
  /** Whether the downgrades and the step-01 checkpoint were already journaled (options.journal). */
  journaled?: boolean;
  databaseName?: string;
}

// Journaling: New-FoundationWorkspace.ps1 wrote each `downgrade` event (stage 01-foundation, payload number,
// capability, reason, consequence) as it happened and then `checkpoint` (01-foundation: outcome, workspacePath, tag,
// downgrades); Save-StageCheckpoint.ps1 wrote `checkpoint` (stageId, stageNumber, commit, tag, backupPath,
// checkpointAt). An implementation may write them itself (preferred: the order then matches the POC); when it does
// not, the pipeline writes them from the returned result right after the call (src/pipeline/run.ts, stage.ts).

export type ProvisionWorkspace = (options: ProvisionOptions) => Promise<ProvisionResult>;

// --------------------------------------------------------------- the site ---

/** Implemented by workspace-tools/lib/site.mjs (copied into each workspace) and re-exported by src/workspace/site.ts. */
export interface SiteStatus {
  running: boolean;
  pid: number | null;
  url: string | null;
  healthy: boolean;
  /** The health endpoint probed, when known. */
  healthUrl?: string | null;
  /** stopSite only: whether a running site process was stopped. */
  stopped?: boolean;
}

export interface SiteControl {
  startSite(workspacePath: string, options?: { timeoutSeconds?: number }): Promise<SiteStatus>;
  stopSite(workspacePath: string): Promise<SiteStatus>;
  restartSite(workspacePath: string, options?: { timeoutSeconds?: number }): Promise<SiteStatus>;
  getSiteStatus(workspacePath: string): Promise<SiteStatus>;
}

// ------------------------------------------------------------------- gates ---

/** What every gate gets: the same inputs the node gates receive on their command line (contract section 10). */
export interface GateContext {
  gateId: string;
  stageId: string;
  /** stage-spec.resolved.json of the stage. */
  specPath: string;
  workspacePath: string;
  /** Where the gate writes gate-<id>.json. */
  outPath: string;
  logPath: string;
  /** Report every finding as minor (the stage lists the gate in its minor gates). */
  minor: boolean;
  definition: GateDefinition;
  /** Variables the gate's child processes need (MANAGEMENT_API_SECRET), for the child only, never logged. */
  env?: Record<string, string>;
}

export interface GateFinding {
  requirement: string;
  severity: 'blocker' | 'minor';
  evidence: string;
  reproduce: string | null;
}

/** Same shape the node gates write (verify gate-*.json in parity/goldens). */
export interface GateResult {
  gate: string;
  stageId: string;
  startedAt: string;
  finishedAt: string;
  passed: boolean;
  minor: boolean;
  /** The gate did not run because a gate it needs failed or was skipped in the same pass (D-14); passed is false. */
  skipped?: boolean;
  /** The needed gates that did not pass, when skipped. */
  skippedBecause?: string[];
  command: string;
  logPath: string;
  findings: GateFinding[];
}

/** Implemented by src/gates/builtin/<id>.ts, each exporting `run: RunBuiltinGate`, for mcp, build, unit, ci-store, boot, forms, e2e, a11y. */
export type RunBuiltinGate = (context: GateContext) => Promise<GateResult>;

// -------------------------------------------------------------- checkpoint ---

/** Implemented by src/workspace/checkpoint.ts as `saveStageCheckpoint`. */
export interface CheckpointOptions {
  workspacePath: string;
  runDir: string;
  stageId: string;
  stageNumber: string;
  /** Commit message subject, e.g. `stage 02: 02-brochure_site`. */
  message: string;
  tag: string;
  /** Licence whose opening characters the secret scan looks for; defaults to workspace-info.json's licenseFile. */
  licenseFile?: string;
  /** Skip the database backup (the POC's -SkipDatabaseBackup). */
  skipDatabaseBackup?: boolean;
  /** Journal the checkpoint event into runDir, as the POC did. Default true. */
  journal?: boolean;
}

export interface CheckpointResult {
  outcome: 'green' | 'failed';
  commit: string | null;
  tag: string | null;
  backupPath: string | null;
  failureReason: string | null;
  /** Whether the checkpoint event was already journaled (options.journal). */
  journaled?: boolean;
}

export type SaveStageCheckpoint = (options: CheckpointOptions) => Promise<CheckpointResult>;

// ---------------------------------------------------------- build resources ---

// ------------------------------------------------------------ xperience update ---

/**
 * Implemented by src/workspace/xperience.ts as `updateXperienceVersion` (POC Update-XperienceVersion): the documented
 * in-place update of a CI project to `version`, as one commit; `updated` is false when the workspace is new enough.
 */
export type UpdateXperienceVersion = (options: {
  workspacePath: string;
  version: string;
  logDirectory: string;
  log?: (line: string) => void;
}) => Promise<{ updated: boolean; from: string; to: string; commit?: string }>;

// -------------------------------------------------------------- build summary ---

/**
 * Implemented by src/workspace/build-summary.ts as `writeBuildSummary`: the build summary admin app in the workspace,
 * refreshed from the run's result, stage specs and report, and committed. Never throws for the build's sake: when it
 * can't be added, `skipped` says why and the workspace is as it was.
 */
export type WriteBuildSummary = (options: {
  workspacePath: string;
  runDir: string;
  result: Record<string, unknown>;
  scope: { primaryLanguage: string; languages: string[]; secondChannel: string | null; adminLanguage: string | null };
  logDirectory: string;
  log?: (line: string) => void;
}) => Promise<{ installed: boolean; projectPath: string; commit: string | null; skipped?: string }>;

/** Implemented by src/workspace/build-resources.ts: link <workspace>/build_resources to a stage's inputs (POC Set-WorkspaceBuildResource). */
export type LinkBuildResources = (options: { workspacePath: string; buildResourcesPath: string; projectPath?: string }) => Promise<boolean>;
