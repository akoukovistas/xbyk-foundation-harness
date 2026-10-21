// kfb compile: brief -> stage specs (plan section 4). Refuses unless readiness is ready or ready-with-warnings for
// exactly the current brief. A precompiled brief (POC passthrough) is only re-validated: its compiled/stages are what
// the build reads, unchanged. A decomposed or assembled brief is compiled through the run-folder shim and the POC's
// ingest phases P3/P4/P5 (src/compile/compile.ts).
import { readdir } from 'node:fs/promises';
import path from 'node:path';

import { compileDecomposed, CompileFailed, type CompiledRecord, type DecomposedCompileOptions } from '../compile/compile.ts';
import { validateStageSpec, type StageSpec } from '../spec/validate.ts';
import { BRIEF_PATHS, BriefError, briefPath, computeBriefHash, isFile, loadBrief, readJson, writeJson } from './load.ts';
import { currentReadiness } from './readiness/ready.ts';
import type { ReadinessVerdict } from './types.ts';

/** The brief is not in a state compile accepts (exit code 1). */
export class CompileRefused extends Error {}

/** What compile cannot do yet (exit code 2). */
export class NotImplemented extends Error {}

/** A phase of compile failed, or the compiled stages fail their checks (exit code 1). */
export { CompileFailed };

export interface StagePlanEntry {
  stageId: string;
  schemaVersion: number | null;
  enabled: boolean;
  disabledReason?: string;
  routes: number;
  designFiles: number;
  acceptance: number;
  /** Compiled briefs: the stage's preflight summary. */
  checks?: string;
}

export interface CompileResult {
  mode: 'precompiled' | 'compiled';
  verdict: ReadinessVerdict;
  briefHash: string;
  stagesDir: string;
  stages: StagePlanEntry[];
  written: boolean;
  /** Compiled briefs: the compile record (what compiled/COMPILED.json holds). */
  record?: CompiledRecord;
}

export type CompileOptions = DecomposedCompileOptions;

export async function compileBrief(dir: string, options: CompileOptions = {}): Promise<CompileResult> {
  const root = path.resolve(dir);
  const brief = await loadBrief(root);
  const { manifest } = brief;
  const readiness = await currentReadiness(root);
  if (!readiness.ok) throw new CompileRefused(readiness.reason ?? 'the brief is not ready');

  if (!manifest.precompiled) {
    const briefHash = await computeBriefHash(root);
    const record = await compileDecomposed(brief, briefHash, options);
    return {
      mode: 'compiled',
      verdict: readiness.verdict!,
      briefHash,
      stagesDir: briefPath(root, BRIEF_PATHS.compiledStages),
      stages: record.stages.map((s) => ({
        stageId: s.stageId, schemaVersion: s.schemaVersion, enabled: s.enabled, ...(s.disabledReason ? { disabledReason: s.disabledReason } : {}),
        routes: s.routes, designFiles: s.designFiles, acceptance: s.acceptance, checks: s.checks.summary,
      })),
      written: !options.preview,
      record,
    };
  }
  if (options.dryRun || options.responsesDir) throw new CompileRefused('a precompiled brief has no reasoning phase to run: kfb compile only re-checks its stages (leave out --dry-run and --responses)');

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
  const record = result.record;
  const lines = [`Stage plan (${result.mode}${record?.dryRun ? ', dry run' : ''}, readiness ${result.verdict}, brief ${result.briefHash.slice(0, 12)}):`];
  for (const phase of record?.phases ?? []) {
    const cost = phase.costUsd > 0 ? `, ${phase.costUsd.toFixed(2)} USD` : '';
    lines.push(`  ${phase.label.padEnd(24)} ${phase.status}${phase.promptKb ? ` (prompt ${phase.promptKb} KB${cost})` : cost}`);
  }
  for (const stage of result.stages) {
    const checks = stage.checks ? `; ${stage.checks}` : '';
    lines.push(stage.enabled
      ? `  ${stage.stageId.padEnd(24)} build   ${stage.routes} route(s), ${stage.designFiles} design file(s), ${stage.acceptance} acceptance check(s)${checks}`
      : `  ${stage.stageId.padEnd(24)} skip    ${stage.disabledReason ?? 'disabled'}`);
  }
  if (record && result.stages.length === 0) lines.push('  (preview: the stages are assembled once the spec writer has answered)');
  if (record) lines.push(`Sessions: ${record.totalCostUsd.toFixed(2)} USD`);
  for (const warning of record?.warnings ?? []) lines.push(`  warning: ${warning}`);
  lines.push(`Stage inputs: ${result.stagesDir}`);
  return lines.join('\n');
}

/**
 * Used by kfb build --brief: the folder to build from, after the same readiness and hash checks compile makes. A
 * decomposed brief needs a successful compile of exactly the current brief; a compile from sample responses
 * (kfb compile --dry-run) only feeds a dry-run build.
 */
export async function resolveBriefStages(dir: string, options: { dryRun?: boolean } = {}): Promise<string> {
  const root = path.resolve(dir);
  const { manifest } = await loadBrief(root);
  const readiness = await currentReadiness(root);
  if (!readiness.ok) throw new BriefError(readiness.reason ?? 'the brief is not ready');
  const stagesDir = briefPath(root, BRIEF_PATHS.compiledStages);
  if (!manifest.precompiled) {
    const recordFile = briefPath(root, BRIEF_PATHS.compiledRecord);
    const record = isFile(recordFile) ? await readJson<Partial<CompiledRecord>>(recordFile).catch(() => undefined) : undefined;
    if (!record || record.mode !== 'compiled') throw new BriefError('the brief is not compiled: run kfb compile first');
    if (record.briefHash !== await computeBriefHash(root)) throw new BriefError('the brief changed since it was compiled: run kfb compile again');
    if (record.ok !== true) throw new BriefError(`the last compile failed its checks (see ${BRIEF_PATHS.compiledRecord}): fix the brief and run kfb compile again`);
    if (record.dryRun && !options.dryRun) throw new BriefError('the brief was compiled from sample responses (kfb compile --dry-run): build it with --dry-run, or run kfb compile without --dry-run first');
  }
  const hasStages = (await readdir(stagesDir, { withFileTypes: true }).catch(() => [])).some((e) => e.isDirectory() && isFile(path.join(stagesDir, e.name, 'stage-spec.json')));
  if (!hasStages) throw new BriefError(`${stagesDir} holds no stage-spec.json`);
  return stagesDir;
}
