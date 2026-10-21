// Loads feature packs (packs/<id>/pack.json), applies an optional run profile and checks the set is coherent. This
// replaces the POC's Import-StageManifest and stages/Test-StageManifest.ps1.
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Ajv2020 } from 'ajv/dist/2020.js';

import type { GateDefinition, Pack, PackSet, PlannedStage, Profile } from './types.ts';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const PACKS_DIR = path.join(REPO_ROOT, 'packs');
const SCHEMAS_DIR = path.join(REPO_ROOT, 'schemas');

export class PackError extends Error {
  readonly problems: string[];
  constructor(problems: string[]) {
    super(`pack set is invalid:\n  ${problems.join('\n  ')}`);
    this.problems = problems;
  }
}

async function readJson<T>(file: string): Promise<T> {
  return JSON.parse((await readFile(file, 'utf8')).replace(/^﻿/, '')) as T;
}

let validators: Promise<{ pack: (data: unknown) => string[]; profile: (data: unknown) => string[] }> | undefined;

function getValidators() {
  validators ??= (async () => {
    const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, allowUnionTypes: true });
    const packSchema = await readJson<object>(path.join(SCHEMAS_DIR, 'pack.schema.json'));
    const profileSchema = await readJson<object>(path.join(SCHEMAS_DIR, 'profile.schema.json'));
    ajv.addSchema(packSchema);
    const wrap = (validate: ReturnType<typeof ajv.compile>) => (data: unknown) =>
      validate(data) ? [] : (validate.errors ?? []).map((e) => `${e.instancePath || '/'} ${e.message}`);
    return { pack: wrap(ajv.getSchema(String((packSchema as { $id: string }).$id))!), profile: wrap(ajv.compile(profileSchema)) };
  })();
  return validators;
}

export interface LoadOptions {
  packsDir?: string;
  /** Pack ids to load; default every pack folder. */
  include?: string[];
  /** Profile id, read from <packsDir>/_profiles/<id>.json. */
  profile?: string;
}

export async function loadPackSet(options: LoadOptions = {}): Promise<PackSet> {
  const packsDir = options.packsDir ?? PACKS_DIR;
  const { pack: validatePack, profile: validateProfile } = await getValidators();
  const problems: string[] = [];

  const folders = (await readdir(packsDir, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('_'))
    .map((entry) => entry.name)
    .filter((name) => existsSync(path.join(packsDir, name, 'pack.json')))
    .sort();

  const loaded: { pack: Pack; dir: string }[] = [];
  for (const folder of folders) {
    const dir = path.join(packsDir, folder);
    const pack = await readJson<Pack>(path.join(dir, 'pack.json'));
    const errors = validatePack(pack);
    if (errors.length > 0) {
      problems.push(...errors.map((e) => `${folder}/pack.json: ${e}`));
      continue;
    }
    if (pack.id !== folder) problems.push(`${folder}/pack.json: id '${pack.id}' must match its folder name`);
    if (options.include && !options.include.includes(pack.id)) continue;
    loaded.push({ pack, dir });
  }
  for (const id of options.include ?? []) {
    if (!loaded.some((l) => l.pack.id === id)) problems.push(`pack '${id}' was requested but not found`);
  }
  for (const { pack } of loaded) {
    for (const required of pack.requires ?? []) {
      if (!loaded.some((l) => l.pack.id === required)) problems.push(`${pack.id} requires pack '${required}', which is not in the set`);
    }
  }

  // Dependencies first, so a pack's gates and settings are known before the packs that build on it.
  const ordered: typeof loaded = [];
  const visit = (entry: (typeof loaded)[number], trail: string[]) => {
    if (ordered.includes(entry)) return;
    if (trail.includes(entry.pack.id)) {
      problems.push(`packs require each other in a cycle: ${[...trail, entry.pack.id].join(' -> ')}`);
      return;
    }
    for (const required of entry.pack.requires ?? []) {
      const dependency = loaded.find((l) => l.pack.id === required);
      if (dependency) visit(dependency, [...trail, entry.pack.id]);
    }
    ordered.push(entry);
  };
  for (const entry of loaded) visit(entry, []);
  loaded.splice(0, loaded.length, ...ordered);

  const gates: PackSet['gates'] = {};
  let maxRunBudgetUsd = 0;
  for (const { pack } of loaded) {
    for (const [id, gate] of Object.entries(pack.gates ?? {})) {
      if (gates[id]) problems.push(`gate '${id}' is declared by both ${gates[id].packId} and ${pack.id}`);
      else gates[id] = { ...gate, packId: pack.id };
    }
    if (pack.run?.maxBudgetUsd) maxRunBudgetUsd = Math.max(maxRunBudgetUsd, pack.run.maxBudgetUsd);
  }
  for (const [id, gate] of Object.entries(gates)) {
    for (const need of gate.needs ?? []) {
      if (need === id) problems.push(`gate '${id}' needs itself`);
      else if (!gates[need]) problems.push(`gate '${id}' needs gate '${need}', which no pack declares`);
    }
  }

  let stages: PlannedStage[] = loaded.flatMap(({ pack, dir }) =>
    (pack.stages ?? []).map((stage) => ({ ...stage, packId: pack.id, packDir: dir, stageId: `${stage.id}-${stage.slug}` })),
  );

  let profileId: string | null = null;
  if (options.profile) {
    const file = path.join(packsDir, '_profiles', `${options.profile}.json`);
    if (!existsSync(file)) throw new PackError([`profile '${options.profile}' not found at ${file}`]);
    const profile = await readJson<Profile>(file);
    const errors = validateProfile(profile);
    if (errors.length > 0) throw new PackError(errors.map((e) => `_profiles/${options.profile}.json: ${e}`));
    profileId = profile.id;
    if (profile.run?.maxBudgetUsd) maxRunBudgetUsd = profile.run.maxBudgetUsd;
    for (const id of profile.removeGates ?? []) delete gates[id];
    const replaced = profile.stages ?? {};
    for (const id of Object.keys(replaced)) {
      if (!stages.some((s) => s.id === id)) problems.push(`profile '${profile.id}' replaces stage ${id}, which no pack declares`);
    }
    stages = stages
      .filter((stage) => !profile.only || stage.id in replaced)
      .map((stage) => (stage.id in replaced ? { ...replaced[stage.id], packId: stage.packId, packDir: stage.packDir, stageId: `${replaced[stage.id].id}-${replaced[stage.id].slug}` } : stage));
  }

  stages.sort((a, b) => a.order - b.order);
  problems.push(...checkStages(stages, gates));
  if (problems.length > 0) throw new PackError(problems);
  return { packs: loaded.map((l) => l.pack), gates, stages, maxRunBudgetUsd, profile: profileId, warnings: budgetWarnings(stages, maxRunBudgetUsd) };
}

// Budget arithmetic is advisory: the harness enforces the caps at run time, and the POC's own manifest exceeds both
// sums (Kentico/xbyk-foundation-poc#4), so a hard rule here would reject the baseline.
export function budgetWarnings(stages: PlannedStage[], maxRunBudgetUsd: number): string[] {
  const warnings: string[] = [];
  let total = 0;
  for (const stage of stages) {
    const ceiling = stage.budget.maxUsd + (stage.budget.perLanguageUsd ?? 0);
    const packages = stage.workPackages.reduce(
      (sum, wp) => sum + wp.budgetUsd * (wp.fanOut?.kind === 'pageShards' ? wp.fanOut.count : 1),
      0,
    );
    if (packages > ceiling) {
      warnings.push(`stage ${stage.stageId}: work-package budgets total $${packages}, above the stage ceiling of $${ceiling}`);
    }
    total += ceiling;
  }
  if (total > maxRunBudgetUsd) warnings.push(`the stage ceilings total $${total}, above the run cap of $${maxRunBudgetUsd}`);
  return warnings;
}

// The rules stages/Test-StageManifest.ps1 enforced in the POC, plus the ones packs make necessary.
function checkStages(stages: PlannedStage[], gates: Record<string, GateDefinition>): string[] {
  const problems: string[] = [];
  const seen = new Map<string, string>();
  for (const stage of stages) {
    const where = `stage ${stage.stageId} (${stage.packId})`;
    if (seen.has(stage.id)) problems.push(`${where}: stage id ${stage.id} is also declared by ${seen.get(stage.id)}`);
    seen.set(stage.id, stage.packId);
    const sameOrder = stages.filter((s) => s.order === stage.order);
    if (sameOrder.length > 1 && sameOrder[0] === stage) problems.push(`stages ${sameOrder.map((s) => s.id).join(', ')} share order ${stage.order}`);

    for (const gate of [...stage.gates.order, ...stage.gates.minor]) {
      if (!gates[gate]) problems.push(`${where}: gate '${gate}' is not declared by any pack`);
    }
    for (const gate of stage.gates.minor) {
      if (!stage.gates.order.includes(gate)) problems.push(`${where}: minor gate '${gate}' is not in the gate order`);
    }
    // D-14: a needed gate must have its verdict before the gate that needs it - earlier among the sequential gates, or
    // any sequential gate for a parallel one (parallel gates start together, so one cannot wait for another).
    const runOrder = [...stage.gates.order.filter((g) => !gates[g]?.parallel), ...stage.gates.order.filter((g) => gates[g]?.parallel)];
    for (const [index, gate] of runOrder.entries()) {
      for (const need of gates[gate]?.needs ?? []) {
        const at = runOrder.indexOf(need);
        if (at < 0) continue;
        if (gates[gate]?.parallel && gates[need]?.parallel) problems.push(`${where}: parallel gate '${gate}' needs parallel gate '${need}'`);
        else if (at > index) problems.push(`${where}: gate '${gate}' needs '${need}', which runs after it`);
      }
    }
    if (stage.timeouts.fixMinutes.length < stage.maxFixAttempts) problems.push(`${where}: fewer fix timeouts than fix attempts`);
    if (stage.budget.fixFractions.length < stage.maxFixAttempts) problems.push(`${where}: fewer fix budget fractions than fix attempts`);

    const ids = new Set(stage.workPackages.map((wp) => wp.id));
    const builders = new Map<string, string[]>();
    for (const wp of stage.workPackages) {
      if (!wp.id.startsWith(`${stage.id}.`)) problems.push(`${where}: work package ${wp.id} does not belong to stage ${stage.id}`);
      if (!existsSync(path.join(stage.packDir, wp.template))) problems.push(`${where}: template ${wp.template} of ${wp.id} not found`);
      for (const dep of [...wp.dependsOn, ...(wp.completedBy ?? [])]) {
        if (!ids.has(dep)) problems.push(`${where}: ${wp.id} refers to unknown work package ${dep}`);
      }
      if (wp.builds) builders.set(wp.group, [...(builders.get(wp.group) ?? []), wp.id]);
    }
    for (const [group, list] of builders) {
      if (list.length > 1) problems.push(`${where}: group ${group} has more than one building package (${list.join(', ')})`);
    }
    // Dependencies must point at an earlier group, so groups can run in order.
    const groupOf = new Map(stage.workPackages.map((wp) => [wp.id, wp.group]));
    for (const wp of stage.workPackages) {
      for (const dep of wp.dependsOn) {
        const depGroup = groupOf.get(dep);
        if (depGroup && depGroup >= wp.group) problems.push(`${where}: ${wp.id} (group ${wp.group}) depends on ${dep} in group ${depGroup}`);
      }
    }
  }
  return problems;
}
