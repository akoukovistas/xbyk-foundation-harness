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
}

export interface ProvisionResult {
  workspacePath: string;
  /** Capability downgrades the run must journal (POC `downgrade` events), e.g. a fallback design-conventions skill. */
  downgrades: { capability: string; reason: string; consequence: string }[];
}

export type ProvisionWorkspace = (options: ProvisionOptions) => Promise<ProvisionResult>;

// --------------------------------------------------------------- the site ---

/** Implemented by workspace-tools/lib/site.mjs (copied into each workspace) and re-exported by src/workspace/site.ts. */
export interface SiteStatus {
  running: boolean;
  pid: number | null;
  url: string | null;
  healthy: boolean;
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
  command: string;
  logPath: string;
  findings: GateFinding[];
}

/** Implemented by src/gates/builtin/<id>.ts, each exporting `run: RunBuiltinGate`, for mcp, build, unit, ci-store, boot, e2e, a11y. */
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
}

export interface CheckpointResult {
  outcome: 'green' | 'failed';
  commit: string | null;
  tag: string | null;
  backupPath: string | null;
  failureReason: string | null;
}

export type SaveStageCheckpoint = (options: CheckpointOptions) => Promise<CheckpointResult>;

// ---------------------------------------------------------- build resources ---

/** Implemented by src/workspace/build-resources.ts: link <workspace>/build_resources to a stage's inputs (POC Set-WorkspaceBuildResource). */
export type LinkBuildResources = (options: { workspacePath: string; buildResourcesPath: string; projectPath?: string }) => Promise<boolean>;
