// kfb compile: brief -> stage specs (plan section 4). Refuses unless readiness is ready or ready-with-warnings for
// exactly the current brief. A precompiled brief (POC passthrough) is only re-validated: its compiled/stages are what
// the build reads, unchanged. Compiling a decomposed brief (the run-folder shim + P3/P4/P5) is M6 part 2.
import { readdir } from 'node:fs/promises';
import path from 'node:path';

import { validateStageSpec, type StageSpec } from '../spec/validate.ts';
import { BRIEF_PATHS, BriefError, briefPath, computeBriefHash, isFile, loadBrief, readJson, writeJson } from './load.ts';
import { currentReadiness } from './readiness/ready.ts';
import type { ReadinessVerdict } from './types.ts';

/** The brief is not in a state compile accepts (exit code 1). */
export class CompileRefused extends Error {}

/** What compile cannot do yet (exit code 2). */
export class NotImplemented extends Error {}

export interface StagePlanEntry {
  stageId: string;
  schemaVersion: number | null;
  enabled: boolean;
  disabledReason?: string;
  routes: number;
  designFiles: number;
  acceptance: number;
}

export interface CompileResult {
  mode: 'precompiled';
  verdict: ReadinessVerdict;
  briefHash: string;
  stagesDir: string;
  stages: StagePlanEntry[];
  written: boolean;
}

export async function compileBrief(dir: string, options: { preview?: boolean } = {}): Promise<CompileResult> {
  const root = path.resolve(dir);
  const { manifest } = await loadBrief(root);
  if (!manifest.precompiled) {
    throw new NotImplemented('compiling a decomposed brief into stage specs is not implemented yet (M6 part 2: P3/P4/P5 compile via the run-folder shim). Import a POC run with kfb prepare --mode passthrough to build today.');
  }
  const readiness = await currentReadiness(root);
  if (!readiness.ok) throw new CompileRefused(readiness.reason ?? 'the brief is not ready');

  const stagesDir = briefPath(root, BRIEF_PATHS.compiledStages);
  const folders = (await readdir(stagesDir, { withFileTypes: true }).catch(() => [])).filter((e) => e.isDirectory()).map((e) => e.name).sort();
  const stages: StagePlanEntry[] = [];
  const problems: string[] = [];
  for (const stageId of folders) {
    const file = path.join(stagesDir, stageId, 'stage-spec.json');
    if (!isFile(file)) continue;
    const spec = await readJson<StageSpec>(file);
    const { version, errors } = validateStageSpec(spec);
    problems.push(...errors.map((e) => `${stageId}/stage-spec.json ${e}`));
    stages.push({
      stageId,
      schemaVersion: version,
      enabled: spec.enabled !== false,
      ...(spec.disabledReason ? { disabledReason: spec.disabledReason } : {}),
      routes: (spec.routes ?? []).length,
      designFiles: (spec.designFiles ?? []).length,
      acceptance: (spec.acceptance ?? []).length,
    });
  }
  if (stages.length === 0) throw new CompileRefused(`${stagesDir} holds no stage-spec.json`);
  if (problems.length > 0) throw new CompileRefused(`the compiled stage specs do not match their schema:\n  ${problems.slice(0, 20).join('\n  ')}`);
  const briefHash = await computeBriefHash(root);
  if (!options.preview) {
    // compiled/COMPILED.json is outside the brief hash, so recording the compile keeps the verdict current.
    await writeJson(briefPath(root, BRIEF_PATHS.compiledRecord), { schemaVersion: 1, mode: 'precompiled', briefHash, compiledAt: new Date().toISOString(), stages });
  }
  return { mode: 'precompiled', verdict: readiness.verdict!, briefHash, stagesDir, stages, written: !options.preview };
}

export function formatStagePlan(result: CompileResult): string {
  const lines = [`Stage plan (${result.mode}, readiness ${result.verdict}, brief ${result.briefHash.slice(0, 12)}):`];
  for (const stage of result.stages) {
    lines.push(stage.enabled
      ? `  ${stage.stageId.padEnd(24)} build   ${stage.routes} route(s), ${stage.designFiles} design file(s), ${stage.acceptance} acceptance check(s)`
      : `  ${stage.stageId.padEnd(24)} skip    ${stage.disabledReason ?? 'disabled'}`);
  }
  lines.push(`Stage inputs: ${result.stagesDir}`);
  return lines.join('\n');
}

/** Used by kfb build --brief: the folder to build from, after the same readiness and hash checks compile makes. */
export async function resolveBriefStages(dir: string): Promise<string> {
  const root = path.resolve(dir);
  const { manifest } = await loadBrief(root);
  const readiness = await currentReadiness(root);
  if (!readiness.ok) throw new BriefError(readiness.reason ?? 'the brief is not ready');
  const stagesDir = briefPath(root, BRIEF_PATHS.compiledStages);
  const hasStages = (await readdir(stagesDir, { withFileTypes: true }).catch(() => [])).some((e) => e.isDirectory() && isFile(path.join(stagesDir, e.name, 'stage-spec.json')));
  if (!hasStages) throw new BriefError(manifest.precompiled ? `${stagesDir} holds no stage-spec.json` : 'the brief is not compiled: run kfb compile first (compiling a decomposed brief is M6 part 2)');
  return stagesDir;
}
