// Translation between the POC's stage manifest (stages/stages.psd1, as JSON) and feature packs. Used once to create
// the core packs (tools/packs/convert-poc-manifest.ts) and kept so a test can prove the packs still say exactly what
// the POC manifest said.
import type { Condition, GateDefinition, Pack, PackSet, Profile, Stage, WorkPackage } from './types.ts';

export interface PocWorkPackage {
  Id: string;
  Name: string;
  Template: string;
  DependsOn: string[];
  Group: string;
  Owns: 'code' | 'content';
  Builds: boolean;
  MaxBudgetUsd: number;
  TimeoutMinutes: number;
  PageShards?: number;
  PerLanguage?: boolean;
  CompletedBy?: string[];
}

export interface PocStage {
  Id: string;
  Name: string;
  RunWhen: 'Always' | 'Languages' | 'Never';
  MaxBudgetUsd: number;
  PerLanguageBudgetUsd?: number;
  BuilderTimeoutMinutes: number;
  FixTimeoutMinutes: number[];
  FixBudgetFraction: number[];
  MaxFixAttempts: number;
  /** POC e30db6e: the version an older workspace is updated to before the stage's builders start. */
  MinXperienceVersion?: string;
  Model: string;
  Effort: Stage['builder']['effort'];
  WorkPackages: PocWorkPackage[];
  Gates: string[];
  MinorGates: string[];
  Judge: { Static: boolean; Runtime: boolean; Model: string; Effort: Stage['judge']['effort']; MaxBudgetUsd: number; TimeoutMinutes: number };
}

export type PocGate = { Kind: 'node'; Script: string } | { Kind: 'powershell'; Function: string };

export interface PocManifest {
  SchemaVersion: 1;
  MaxRunBudgetUsd: number;
  GateCatalog: Record<string, PocGate>;
  Stages: PocStage[];
}

// The POC's PowerShell gates (scripts/modules/gates.psm1) become harness built-ins with the gate's own id.
const POC_GATE_FUNCTIONS: Record<string, string> = {
  mcp: 'Invoke-McpGate',
  build: 'Invoke-BuildGate',
  unit: 'Invoke-UnitGate',
  'ci-store': 'Invoke-CiStoreGate',
  boot: 'Invoke-BootGate',
  e2e: 'Invoke-E2eGate',
  a11y: 'Invoke-A11yGate',
  forms: 'Invoke-FormsGate',
};

// Invoke-StagePipeline.ps1 runs these concurrently once the sequential gates pass.
const POC_CONCURRENT_GATES = new Set(['e2e', 'a11y', 'design', 'chrome']);

const POC_GATE_DIR = 'verify/gates/';
const GATE_DIR = 'gates/';

// D-14: what each gate needs earlier in the same pass. The POC had no such field - it stopped a pass at the first
// failed gate - so this is the port's own data, and gateToPoc drops it (the POC manifest round trip stays exact).
export const GATE_NEEDS: Readonly<Record<string, readonly string[]>> = {
  codegen: ['build'],
  unit: ['build'],
  'ci-store': ['build'],
  boot: ['build'],
  smoke: ['boot'],
  search: ['boot'],
  e2e: ['boot'],
  a11y: ['boot'],
  design: ['boot'],
  chrome: ['boot'],
  forms: ['boot'],
};

export function gateFromPoc(id: string, gate: PocGate): GateDefinition {
  const extra = {
    ...(POC_CONCURRENT_GATES.has(id) ? { parallel: true } : {}),
    ...(GATE_NEEDS[id] ? { needs: [...GATE_NEEDS[id]] } : {}),
  };
  if (gate.Kind === 'node') return { runner: 'node', script: GATE_DIR + gate.Script.slice(POC_GATE_DIR.length), ...extra };
  const builtin = Object.entries(POC_GATE_FUNCTIONS).find(([, fn]) => fn === gate.Function)?.[0];
  if (!builtin) throw new Error(`unknown POC gate function ${gate.Function}`);
  return { runner: 'builtin', builtin, ...extra };
}

export function gateToPoc(gate: GateDefinition): PocGate {
  if (gate.runner === 'node') return { Kind: 'node', Script: POC_GATE_DIR + gate.script!.slice(GATE_DIR.length) };
  return { Kind: 'powershell', Function: POC_GATE_FUNCTIONS[gate.builtin!] };
}

function whenFromPoc(runWhen: PocStage['RunWhen']): Condition {
  if (runWhen === 'Languages') return { fact: 'run.languages.extra', nonEmpty: true };
  if (runWhen === 'Never') return { never: true };
  return { always: true };
}

function whenToPoc(when: Condition): PocStage['RunWhen'] {
  if ('always' in when) return 'Always';
  if ('never' in when) return 'Never';
  if ('fact' in when && when.fact === 'run.languages.extra' && when.nonEmpty) return 'Languages';
  throw new Error(`condition ${JSON.stringify(when)} has no POC RunWhen equivalent`);
}

function packageFromPoc(wp: PocWorkPackage): WorkPackage {
  const out: WorkPackage = {
    id: wp.Id,
    name: wp.Name,
    template: wp.Template,
    dependsOn: wp.DependsOn,
    group: wp.Group,
    owns: wp.Owns,
    builds: wp.Builds,
    budgetUsd: wp.MaxBudgetUsd,
    timeoutMinutes: wp.TimeoutMinutes,
  };
  if (wp.PerLanguage) out.fanOut = { kind: 'perLanguage' };
  if (wp.PageShards) out.fanOut = { kind: 'pageShards', count: wp.PageShards };
  if (wp.CompletedBy) out.completedBy = wp.CompletedBy;
  return out;
}

function packageToPoc(wp: WorkPackage): PocWorkPackage {
  const out: PocWorkPackage = {
    Id: wp.id,
    Name: wp.name,
    Template: wp.template,
    DependsOn: wp.dependsOn,
    Group: wp.group,
    Owns: wp.owns,
    Builds: wp.builds,
    MaxBudgetUsd: wp.budgetUsd,
    TimeoutMinutes: wp.timeoutMinutes,
  };
  if (wp.fanOut?.kind === 'perLanguage') out.PerLanguage = true;
  if (wp.fanOut?.kind === 'pageShards') out.PageShards = wp.fanOut.count;
  if (wp.completedBy) out.CompletedBy = wp.completedBy;
  return out;
}

export function stageFromPoc(stage: PocStage): Stage {
  return {
    id: stage.Id,
    slug: stage.Name,
    order: Number(stage.Id) * 10,
    when: whenFromPoc(stage.RunWhen),
    budget: {
      maxUsd: stage.MaxBudgetUsd,
      ...(stage.PerLanguageBudgetUsd ? { perLanguageUsd: stage.PerLanguageBudgetUsd } : {}),
      fixFractions: stage.FixBudgetFraction,
    },
    timeouts: { builderMinutes: stage.BuilderTimeoutMinutes, fixMinutes: stage.FixTimeoutMinutes },
    maxFixAttempts: stage.MaxFixAttempts,
    ...(stage.MinXperienceVersion ? { minXperienceVersion: stage.MinXperienceVersion } : {}),
    builder: { model: stage.Model, effort: stage.Effort },
    workPackages: stage.WorkPackages.map(packageFromPoc),
    gates: { order: stage.Gates, minor: stage.MinorGates },
    judge: {
      static: stage.Judge.Static,
      runtime: stage.Judge.Runtime,
      model: stage.Judge.Model,
      effort: stage.Judge.Effort,
      budgetUsd: stage.Judge.MaxBudgetUsd,
      timeoutMinutes: stage.Judge.TimeoutMinutes,
    },
  };
}

export function stageToPoc(stage: Stage): PocStage {
  const out: PocStage = {
    Id: stage.id,
    Name: stage.slug,
    RunWhen: whenToPoc(stage.when),
    MaxBudgetUsd: stage.budget.maxUsd,
    BuilderTimeoutMinutes: stage.timeouts.builderMinutes,
    FixTimeoutMinutes: stage.timeouts.fixMinutes,
    FixBudgetFraction: stage.budget.fixFractions,
    MaxFixAttempts: stage.maxFixAttempts,
    ...(stage.minXperienceVersion ? { MinXperienceVersion: stage.minXperienceVersion } : {}),
    Model: stage.builder.model,
    Effort: stage.builder.effort,
    WorkPackages: stage.workPackages.map(packageToPoc),
    Gates: stage.gates.order,
    MinorGates: stage.gates.minor,
    Judge: {
      Static: stage.judge.static,
      Runtime: stage.judge.runtime,
      Model: stage.judge.model,
      Effort: stage.judge.effort,
      MaxBudgetUsd: stage.judge.budgetUsd,
      TimeoutMinutes: stage.judge.timeoutMinutes,
    },
  };
  if (stage.budget.perLanguageUsd) out.PerLanguageBudgetUsd = stage.budget.perLanguageUsd;
  return out;
}

/** The POC manifest this pack set is equivalent to. */
export function toPocManifest(set: PackSet): PocManifest {
  return {
    SchemaVersion: 1,
    MaxRunBudgetUsd: set.maxRunBudgetUsd,
    GateCatalog: Object.fromEntries(Object.entries(set.gates).map(([id, { packId: _, ...gate }]) => [id, gateToPoc(gate)])),
    Stages: set.stages.map(stageToPoc),
  };
}

export interface PackPlan {
  id: string;
  title: string;
  description: string;
  stageIds: string[];
  gateIds: string[];
  requires: string[];
}

/** Splits a POC manifest into packs. Gates not claimed by a stage pack go to the first (core) pack. */
export function packsFromPoc(manifest: PocManifest, plans: PackPlan[]): Pack[] {
  const claimed = new Set(plans.flatMap((p) => p.gateIds));
  return plans.map((plan, index) => {
    const gateIds = index === 0 ? Object.keys(manifest.GateCatalog).filter((id) => !claimed.has(id)) : plan.gateIds;
    const pack: Pack = { schemaVersion: 1, id: plan.id, version: '1.0.0', title: plan.title, description: plan.description };
    if (plan.requires.length > 0) pack.requires = plan.requires;
    pack.modes = ['new-project'];
    if (index === 0) pack.run = { maxBudgetUsd: manifest.MaxRunBudgetUsd };
    if (gateIds.length > 0) {
      pack.gates = Object.fromEntries(gateIds.sort().map((id) => [id, gateFromPoc(id, manifest.GateCatalog[id])]));
    }
    const stages = manifest.Stages.filter((s) => plan.stageIds.includes(s.Id)).map(stageFromPoc);
    if (stages.length > 0) pack.stages = stages;
    return pack;
  });
}

/** A profile that replaces whole stages, e.g. the POC's scripts/stubs/stages.dryrun.psd1. */
export function profileFromPoc(id: string, description: string, manifest: PocManifest, full: PocManifest): Profile {
  return {
    schemaVersion: 1,
    id,
    description,
    run: { maxBudgetUsd: manifest.MaxRunBudgetUsd },
    only: true,
    removeGates: Object.keys(full.GateCatalog).filter((gate) => !(gate in manifest.GateCatalog)).sort(),
    stages: Object.fromEntries(manifest.Stages.map((s) => [s.Id, stageFromPoc(s)])),
  };
}
