// Runs the enabled stages in order against one workspace. Port of the main loop of scripts/Invoke-StagePipeline.ps1.
//
// Stages are strictly sequential - they share a database and a CI repository, and each stage's output is the next
// stage's input - and stage N+1 refuses to start unless N is green.
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

import { getJournalEvents } from '../core/journal.ts';
import { getResumePoint } from '../core/resume.ts';
import type { Condition, PlannedStage } from '../packs/types.ts';
import type { PipelineContext } from './context.ts';
import { earlierStageRecord } from './earlier.ts';
import { roundHalfEven } from './numbers.ts';
import { runStage, type StageRecord } from './stage.ts';

/** The run facts a stage's `when` condition reads. */
export interface RunFacts {
  /** Content languages beyond the primary one. */
  languages: readonly string[];
  adminLanguages?: readonly string[];
  secondChannel?: string | null;
}

/** Whether a stage runs, given its `when` condition and the run's facts (the POC's RunWhen). */
export function evaluateCondition(when: Condition, facts: RunFacts): boolean {
  if ('always' in when) return true;
  if ('never' in when) return false;
  if ('all' in when) return when.all.every((c) => evaluateCondition(c, facts));
  if ('any' in when) return when.any.some((c) => evaluateCondition(c, facts));
  if ('not' in when) return !evaluateCondition(when.not, facts);
  const value = when.fact === 'run.languages.extra' ? facts.languages
    : when.fact === 'run.adminLanguages' ? (facts.adminLanguages ?? [])
    : facts.secondChannel && facts.secondChannel !== 'none' ? [facts.secondChannel] : [];
  return value.length > 0;
}

/** How the POC named a stage's run condition in a skipped record ('RunWhen=Languages'). */
export function describeCondition(when: Condition): string {
  if ('always' in when) return 'RunWhen=Always';
  if ('never' in when) return 'RunWhen=Never';
  if ('fact' in when && when.fact === 'run.languages.extra') return 'RunWhen=Languages';
  if ('fact' in when && when.fact === 'run.adminLanguages') return 'no administration language: none was passed with --admin-language and there is no extra content language';
  return `when=${JSON.stringify(when)}`;
}

export interface PipelineOptions {
  /** Run only these stage ids or numbers. */
  stages?: readonly string[];
  facts: RunFacts;
  /** Skip stages this run's journal already recorded green. */
  resume: boolean;
  /** Re-run a stage the journal recorded green. */
  force?: boolean;
  reviseBriefPath?: string;
  /** Overrides each stage's maxFixAttempts. */
  maxFixAttempts?: number;
  maxRunBudgetUsd: number;
}

export interface PipelineResult {
  stages: StageRecord[];
  spentUsd: number;
  manifest: string;
}

/** runs/<runId>/stages/<NN>-*, matched on the stage number's prefix; null when there is none. */
export async function getStageInputPath(runDir: string, stageNumber: string): Promise<string | null> {
  const stagesRoot = path.join(runDir, 'stages');
  let names: string[];
  try {
    names = (await readdir(stagesRoot, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return null;
  }
  const candidates = names.filter((name) => name.toLowerCase().startsWith(`${stageNumber.toLowerCase()}-`));
  if (candidates.length > 1) throw new Error(`Ambiguous stage inputs for ${stageNumber}: ${candidates.join(', ')}.`);
  return candidates.length === 1 ? path.join(stagesRoot, candidates[0]) : null;
}

/** Why a stage's compiled spec turns it off (`enabled: false`), or null when it is on or there is no spec. */
export async function specDisabledReason(stageInputPath: string | null): Promise<string | null> {
  if (!stageInputPath) return null;
  let spec: { enabled?: unknown; disabledReason?: unknown };
  try {
    spec = JSON.parse(await readFile(path.join(stageInputPath, 'stage-spec.json'), 'utf8'));
  } catch {
    return null;
  }
  if (spec.enabled !== false && spec.enabled !== 'false') return null;
  return typeof spec.disabledReason === 'string' && spec.disabledReason ? spec.disabledReason : 'the spec says enabled:false';
}

function selected(stage: PlannedStage, filter: readonly string[] | undefined): boolean {
  return !filter || filter.length === 0 || filter.includes(stage.id) || filter.includes(stage.stageId);
}

/** Invoke-StagePipeline.ps1: every planned stage in order; returns the stage records and what the run spent. */
export async function runStagePipeline(ctx: PipelineContext, options: PipelineOptions): Promise<PipelineResult> {
  const stages = ctx.packSet.stages;
  ctx.log.info(`Pack set: ${ctx.manifestLabel} (${stages.length} stage(s), ${Object.keys(ctx.packSet.gates).length} gate(s))`);
  const resumePoint = getResumePoint(ctx.runDir);
  const records: StageRecord[] = [];
  let previousTag = 'stage-01-green';
  let previousStageGreen = true;

  for (const stage of stages) {
    const stageId = stage.stageId;
    if (!selected(stage, options.stages)) {
      ctx.log.info(`Skipping ${stageId} (not in --stage).`);
      continue;
    }
    if (!evaluateCondition(stage.when, options.facts)) {
      const reason = describeCondition(stage.when);
      ctx.log.info(`Skipping ${stageId} (${reason}).`);
      records.push({ id: stageId, outcome: 'skipped', reason });
      continue;
    }
    if (options.resume && resumePoint.completedStageIds.includes(stageId) && !options.force && !options.reviseBriefPath) {
      ctx.log.info(`Skipping ${stageId} (already green in this run's journal).`);
      records.push(earlierStageRecord(ctx.runDir, stageId, getJournalEvents(ctx.runDir)));
      previousTag = `stage-${stage.id}-green`;
      continue;
    }
    const refusal = !previousStageGreen ? 'the previous stage is not green'
      : options.maxRunBudgetUsd > 0 && ctx.spent.usd >= options.maxRunBudgetUsd ? 'run budget exhausted' : null;
    if (refusal) {
      // A stage its compiled spec disables would never have run, so it is skipped, not blocked.
      const disabled = await specDisabledReason(await getStageInputPath(ctx.runDir, stage.id));
      if (disabled) {
        ctx.log.info(`Skipping ${stageId}: ${disabled}`);
        records.push({ id: stageId, outcome: 'skipped', reason: disabled });
        continue;
      }
    }
    if (!previousStageGreen) {
      ctx.log.warn(`Refusing to start ${stageId}: the previous stage is not green.`);
      records.push({ id: stageId, outcome: 'blocked', reason: 'the previous stage is not green' });
      break;
    }
    if (options.maxRunBudgetUsd > 0 && ctx.spent.usd >= options.maxRunBudgetUsd) {
      ctx.log.warn(`Refusing to start ${stageId}: the run budget of ${options.maxRunBudgetUsd} USD is spent (${roundHalfEven(ctx.spent.usd, 2)} USD).`);
      records.push({ id: stageId, outcome: 'blocked', reason: 'run budget exhausted' });
      break;
    }

    const stageInputPath = await getStageInputPath(ctx.runDir, stage.id);
    if (!stageInputPath && stage.inputsOptional) {
      // Inputs prepared before the stage existed (a POC run older than its forms stage): nothing to build, not an error.
      const reason = 'no stage inputs (they were prepared before this stage existed)';
      ctx.log.info(`Skipping ${stageId} (${reason}).`);
      records.push({ id: stageId, outcome: 'skipped', reason });
      continue;
    }
    if (!stageInputPath) {
      throw new Error(`No stage inputs for ${stageId} under ${path.join(ctx.runDir, 'stages')}. Pass --inputs to kfb build.`);
    }
    const { record, greenTag } = await runStage(ctx, {
      stage,
      stageInputPath,
      previousTag,
      resume: options.resume,
      resumePoint,
      maxFixAttempts: options.maxFixAttempts ?? stage.maxFixAttempts,
      maxRunBudgetUsd: options.maxRunBudgetUsd,
      reviseBriefPath: options.reviseBriefPath,
    });
    records.push(record);
    if (record.outcome === 'skipped') continue;
    if (greenTag) previousTag = greenTag;
    previousStageGreen = record.outcome === 'green';
  }

  return { stages: records, spentUsd: roundHalfEven(ctx.spent.usd, 4), manifest: ctx.manifestLabel };
}
