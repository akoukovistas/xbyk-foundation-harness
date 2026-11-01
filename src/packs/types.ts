// Shapes of schemas/pack.schema.json and schemas/profile.schema.json.

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type PackMode = 'new-project' | 'existing-project' | 'add-channel';
export type Fact = 'run.languages.extra' | 'run.adminLanguages' | 'run.secondChannel';

export type Condition =
  | { always: true }
  | { never: true }
  | { fact: Fact; nonEmpty?: boolean }
  | { all: Condition[] }
  | { any: Condition[] }
  | { not: Condition };

export interface GateDefinition {
  runner: 'node' | 'builtin';
  script?: string;
  builtin?: string;
  site?: 'none' | 'stopped' | 'running';
  parallel?: boolean;
  /** Gates that must pass earlier in the same pass for this one to run; otherwise it is skipped (D-14). */
  needs?: string[];
}

export type FanOut = { kind: 'perLanguage' } | { kind: 'pageShards'; count: number };

export interface WorkPackage {
  id: string;
  name: string;
  template: string;
  dependsOn: string[];
  group: string;
  owns: 'code' | 'content';
  builds: boolean;
  budgetUsd: number;
  timeoutMinutes: number;
  fanOut?: FanOut;
  completedBy?: string[];
}

export interface Stage {
  id: string;
  slug: string;
  order: number;
  when: Condition;
  budget: { maxUsd: number; perLanguageUsd?: number; fixFractions: number[] };
  timeouts: { builderMinutes: number; fixMinutes: number[] };
  maxFixAttempts: number;
  /** The lowest Xperience version the builders need; an older workspace is updated before they start. */
  minXperienceVersion?: string;
  /** No inputs for the stage skip it (inputs prepared before it existed) instead of stopping the run. */
  inputsOptional?: boolean;
  builder: { model: string; effort: Effort };
  workPackages: WorkPackage[];
  gates: { order: string[]; minor: string[] };
  judge: { static: boolean; runtime: boolean; model: string; effort: Effort; budgetUsd: number; timeoutMinutes: number };
}

export interface Pack {
  schemaVersion: 1;
  id: string;
  version: string;
  title: string;
  description?: string;
  requires?: string[];
  modes?: PackMode[];
  run?: { maxBudgetUsd?: number };
  gates?: Record<string, GateDefinition>;
  stages?: Stage[];
}

export interface Profile {
  schemaVersion: 1;
  id: string;
  description?: string;
  run?: { maxBudgetUsd?: number };
  only?: boolean;
  removeGates?: string[];
  stages?: Record<string, Stage>;
}

/** A stage with the pack it came from, so templates resolve against the pack folder. */
export interface PlannedStage extends Stage {
  packId: string;
  packDir: string;
  /** `<id>-<slug>`: the spec's stageId, the evidence folder and the git tag stem. */
  stageId: string;
}

export interface PackSet {
  packs: Pack[];
  gates: Record<string, GateDefinition & { packId: string }>;
  stages: PlannedStage[];
  maxRunBudgetUsd: number;
  profile: string | null;
  /** Advisory findings, e.g. budgets that cannot all be spent within the run cap. */
  warnings: string[];
}
