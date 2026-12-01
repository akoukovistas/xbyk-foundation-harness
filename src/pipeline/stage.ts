// One stage: resolve its spec, render its prompts, bring the site up and gate the MCP, run the work-package groups,
// then gates, judges and fix passes until it is green or out of attempts, and checkpoint it. Port of the stage body of
// scripts/Invoke-StagePipeline.ps1; the events it journals, their payload keys and their order are the POC's.
import { existsSync, statSync } from 'node:fs';
import { cp, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { EOL } from 'node:os';
import path from 'node:path';

import { getJournalEvents, roundTripTimestamp, writeJournalEvent } from '../core/journal.ts';
import { getPropertyValue, psString, psTruthy, writeJsonFile } from '../core/json.ts';
import type { ResumePoint } from '../core/resume.ts';
import { getTruncatedText } from '../core/text.ts';
import type { PlannedStage } from '../packs/types.ts';
import { resolveStageSpec } from '../spec/resolve.ts';
import { expandPromptTemplateFile } from '../template/expand.ts';
import { formatPageShard } from '../template/shards.ts';
import { testPromptSymmetry } from '../template/symmetry.ts';
import { newPromptValueMap, setPromptValue } from '../template/values.ts';
import { runBuilder, type BuilderRecord } from './builder.ts';
import { STAGE_RECORD_FILE } from './earlier.ts';
import type { PipelineContext } from './context.ts';
import type { GateResult } from './contracts.ts';
import { copyGateLogToWorkspace, getBlockerFindings, getFixPrompt, getRevisionPrompt, hasStartedFix } from './fix.ts';
import { gateBlockerCount, gateFindings, gatePassed } from './gate-result.ts';
import { gateSkipped, runGateSet, splitGateOrder } from './gates.ts';
import { getCriteriaHash, mergeJudgeVerdicts, runJudge, toJudgeSummary, type JudgeRecord } from './judge.ts';
import { roundHalfEven } from './numbers.ts';
import { getWorkPackageSessions, nextGroup, planWorkPackages, retryWaitMinutes, runWorkPackageGroup, type WorkPackageSession } from './work-packages.ts';

/** The table of workspace commands every builder prompt carries (POC Invoke-StagePipeline.ps1). */
export const WORKSPACE_TOOLS = [
  '| Task | Command |',
  '| --- | --- |',
  '| Pick up a code change | `pwsh -File tools/Restart-Site.ps1` |',
  '| Regenerate model classes | `pwsh -File scripts/regen-models.ps1` |',
  '| Check your own work | `pwsh -File scripts/verify.ps1` |',
  "| Management API without MCP | `pwsh -File tools/Invoke-ManagementApi.ps1 -Method POST -Path v1/... -Body '{...}'` |",
].join('\n');

/** What build-result.json keeps of a stage. */
export interface StageRecord {
  id: string;
  outcome: 'green' | 'failed' | 'blocked' | 'skipped';
  reason?: string;
  workPackages?: unknown[];
  gateResults?: unknown[];
  judges?: unknown[];
  fixAttempts?: number;
  builderSeconds?: number;
  stageSeconds?: number;
  costUsd?: number;
  commit?: string | null;
  tag?: string | null;
  evidencePath?: string;
  resultText?: string;
  /** Taken green by an earlier invocation of this run; a resume skipped it. */
  earlier?: boolean;
}

export interface StageRunOptions {
  stage: PlannedStage;
  /** runs/<runId>/stages/<stageId>. */
  stageInputPath: string;
  /** Tag of the previous green stage; the judges grade the delta since it. */
  previousTag: string;
  resume: boolean;
  resumePoint: ResumePoint | null;
  maxFixAttempts: number;
  maxRunBudgetUsd: number;
  /** The owner's brief for revising this green stage. */
  reviseBriefPath?: string;
}

/** The outcome of runStage: the record, or a stage the spec disables. */
export interface StageRunResult {
  record: StageRecord;
  /** The tag the stage left (`stage-NN-green`), when it went green. */
  greenTag: string | null;
}

function isDirectory(dir: string): boolean {
  return existsSync(dir) && statSync(dir).isDirectory();
}

// Set-Content -Encoding UTF8: the text and a line break.
async function setContent(file: string, text: string): Promise<void> {
  await writeFile(file, `${text}${EOL}`, 'utf8');
}

const record = (r: BuilderRecord | Record<string, unknown>, name: string, fallback: unknown = null) => getPropertyValue(r, name, fallback);

/** Renders requirements.md, the e2e tables, the reference material and every session's prompt. */
async function renderStage(ctx: PipelineContext, stage: PlannedStage, stageId: string, spec: Record<string, unknown>, evidencePath: string): Promise<WorkPackageSession[]> {
  const promptValues = newPromptValueMap(spec, { WORKSPACE_TOOLS });

  const requirementsTemplate = path.join(stage.packDir, 'requirements.md.tmpl');
  const requirements = existsSync(requirementsTemplate)
    ? await expandPromptTemplateFile(requirementsTemplate, { values: promptValues, spec })
    : `# Requirements - ${stageId}\n\n${psString(promptValues.get('REQUIREMENTS'))}`;
  await setContent(path.join(evidencePath, 'requirements.md'), requirements);

  // The table-driven e2e axes are generated, never hand-authored: a spec file that restated a route or an origin
  // could disagree with the spec the gates read.
  const e2eTarget = path.join(ctx.workspacePath, 'tests', 'e2e');
  await mkdir(e2eTarget, { recursive: true });
  const tableDir = path.join(ctx.harnessRoot, 'agent-resources', 'project', 'tests', 'e2e');
  if (isDirectory(tableDir)) {
    for (const name of (await readdir(tableDir)).filter((n) => n.endsWith('.ts.tmpl')).sort()) {
      await setContent(path.join(e2eTarget, name.replace(/\.tmpl$/, '')), await expandPromptTemplateFile(path.join(tableDir, name), { values: promptValues, spec }));
    }
  }

  // Reference material the prompts point at, copied where a session can read it.
  const referenceRoot = path.join(ctx.workspacePath, '.harness', 'reference');
  await mkdir(referenceRoot, { recursive: true });
  const sharedReference = path.join(ctx.harnessRoot, 'packs', '_shared', 'reference');
  if (isDirectory(sharedReference)) await cp(sharedReference, referenceRoot, { recursive: true, force: true });
  const stageReference = path.join(stage.packDir, 'reference');
  if (isDirectory(stageReference)) await cp(stageReference, path.join(referenceRoot, stageId), { recursive: true, force: true });

  const promptDirectory = path.join(ctx.workspacePath, '.harness', 'prompts');
  await mkdir(promptDirectory, { recursive: true });
  const symmetryProblems: string[] = [];
  const sessions: WorkPackageSession[] = [];
  for (const wp of stage.workPackages) {
    const templatePath = path.join(stage.packDir, wp.template);
    for (const session of getWorkPackageSessions(wp, stage, spec, ctx.log.warn)) {
      sessions.push(session);
      // A copy, so one package's slots never leak into the next.
      const values = new Map(promptValues);
      setPromptValue(values, 'WP_ID', wp.id);
      setPromptValue(values, 'WP_NAME', wp.name);
      setPromptValue(values, 'WORK_PACKAGE_ID', wp.id);
      setPromptValue(values, 'WORK_PACKAGE_NAME', wp.name);
      setPromptValue(values, 'WORK_PACKAGE_OWNS', wp.owns);
      if (session.language) {
        setPromptValue(values, 'LANGUAGE', session.language);
        setPromptValue(values, 'LANGUAGE_DISPLAY', session.languageDisplay);
      }
      if (session.pageShard) {
        // D-02: the page list itself (the POC listed seven .NET property names per page instead).
        setPromptValue(values, 'PAGE_SHARD', formatPageShard(session.pageShard));
        setPromptValue(values, 'PAGE_SHARD_LABEL', session.pageShardLabel);
        setPromptValue(values, 'SESSION_KEY', session.sessionKey);
      }
      const rendered = await expandPromptTemplateFile(templatePath, { values, spec });
      await setContent(path.join(evidencePath, `prompt-${session.sessionKey}.md`), rendered);
      await setContent(path.join(promptDirectory, `${session.sessionKey}.md`), rendered);
      symmetryProblems.push(...testPromptSymmetry(rendered, spec, `prompt-${session.sessionKey}.md`));
    }
  }
  if (symmetryProblems.length > 0) {
    throw new Error(`Rendered prompts do not point at the stage inputs they were given:\n${symmetryProblems.join('\n')}`);
  }
  return sessions;
}

/** Runs one enabled stage to its end. Throws on a harness error (the build records the run as an error). */
export async function runStage(ctx: PipelineContext, options: StageRunOptions): Promise<StageRunResult> {
  const { stage, stageInputPath } = options;
  const stageNumber = stage.id;
  const stageId = stage.stageId;
  const started = performance.now();
  const evidencePath = path.join(ctx.runDir, 'evidence', stageId);
  await mkdir(evidencePath, { recursive: true });
  // A stage that failed because a package timed out is re-entered the same way as one that was interrupted.
  const point = options.resumePoint;
  const isResumeEntry = options.resume && point !== null && (point.inProgressStageIds.includes(stageId) || point.failedStageIds.includes(stageId));

  writeJournalEvent(ctx.runDir, 'stage-start', { stageId, data: { manifest: ctx.manifestLabel, inputs: stageInputPath, resume: isResumeEntry } });

  // ------------------------------------------------------------ resolve spec ---
  const specPath = path.join(evidencePath, 'stage-spec.resolved.json');
  const spec = await resolveStageSpec({
    specPath: path.join(stageInputPath, 'stage-spec.json'),
    originByPortRole: {
      primary: psString(getPropertyValue(ctx.workspaceInfo, 'origins.primary')),
      secondary: psString(getPropertyValue(ctx.workspaceInfo, 'origins.secondary')),
    },
    run: {
      runId: path.basename(ctx.runDir),
      workspacePath: ctx.workspacePath,
      projectName: psString(ctx.workspaceInfo.projectName),
      database: psString(ctx.workspaceInfo.databaseName),
    },
    outputPath: specPath,
  });

  if (!psTruthy(getPropertyValue(spec, 'enabled', true))) {
    const reason = psString(getPropertyValue(spec, 'disabledReason', 'the spec says enabled:false'));
    ctx.log.info(`Skipping ${stageId}: ${reason}`);
    writeJournalEvent(ctx.runDir, 'stage-end', { stageId, data: { outcome: 'skipped', reason } });
    return { record: { id: stageId, outcome: 'skipped', reason }, greenTag: null };
  }

  // ------------------------------------------------------------------ render ---
  const buildResourcesPath = path.join(stageInputPath, 'build_resources');
  const projectRelativePath = psString(ctx.workspaceInfo.projectPath);
  if (await ctx.workspaceSide.linkBuildResources({
    workspacePath: ctx.workspacePath,
    buildResourcesPath,
    projectPath: projectRelativePath ? path.join(ctx.workspacePath, projectRelativePath) : undefined,
  })) {
    ctx.log.info(`Mounted ${stageId}'s inputs at build_resources`);
  }
  const sessions = await renderStage(ctx, stage, stageId, spec, evidencePath);

  // verify.ps1 in the workspace runs these same gates through `kfb gate`, which resolves them from the same pack set
  // (packsDir + profile) and gate scripts (gateScriptRoot) as this run (src/cli/commands/gate.ts).
  await writeJsonFile(path.join(ctx.workspacePath, '.harness', 'current-stage.json'), {
    stageId,
    stageNumber,
    specPath,
    gates: [...stage.gates.order],
    minorGates: [...stage.gates.minor],
    evidencePath,
    harnessRoot: ctx.harnessRoot,
    runPath: ctx.runDir,
    packsDir: ctx.packsDir ?? null,
    profile: ctx.profile ?? null,
    gateScriptRoot: ctx.gateScriptRoot,
  });

  // ------------------------------------------------------- xperience version ---
  // A stage built on newer platform tooling (07: the Management MCP's Form tools arrived in 31.10.0) first brings an
  // older workspace up to that version, as its own commit, so the builders find the tools they are told to use.
  if (stage.minXperienceVersion && !ctx.dryRun && ctx.workspaceSide.updateXperienceVersion) {
    const update = await ctx.workspaceSide.updateXperienceVersion({
      workspacePath: ctx.workspacePath, version: stage.minXperienceVersion, logDirectory: evidencePath, log: (line) => ctx.log.info(line),
    });
    if (update.updated) {
      ctx.log.info(`Updated Xperience ${update.from} -> ${update.to} for ${stageId}`);
      writeJournalEvent(ctx.runDir, 'xperience-update', { stageId, data: { from: update.from, to: update.to } });
      ctx.workspaceInfo.xperienceVersion = update.to;
    }
  }

  // -------------------------------------------------------------- site + mcp ---
  // The site comes up FIRST: the Management MCP builds its toolset from the running app's OpenAPI document, so an
  // mcp gate against a stopped site tests nothing - which is exactly what a resumed run hits.
  ctx.log.info('Starting the site for the builder sessions');
  await ctx.workspaceSide.site.startSite(ctx.workspacePath, { timeoutSeconds: 300 });
  const mcpResult = await runGateSet(ctx, { gateIds: ['mcp'], stageId, specPath, evidencePath });
  if (!gatePassed(mcpResult[0])) {
    writeJournalEvent(ctx.runDir, 'stage-end', { stageId, data: { outcome: 'failed', reason: 'mcp gate' } });
    return { record: { id: stageId, outcome: 'failed', reason: 'the mcp gate failed before the builder started', gateResults: mcpResult }, greenTag: null };
  }

  // ----------------------------------------------------------- work packages ---
  // The grading criteria as they are before any builder runs. build_resources is linked into the workspace, so a
  // builder can reach them; every judge of this stage re-verifies them against this record (the POC never passed it,
  // and each judge rewrote it: Kentico/xbyk-foundation-poc#9 item 3, D-29). Added files are allowed, changed or
  // removed ones stop the run.
  const criteriaHashPath = path.join(evidencePath, 'criteria-hash.json');
  await writeJsonFile(criteriaHashPath, await getCriteriaHash(stageInputPath));
  const plan = await planWorkPackages(ctx, stage, stageId, sessions, isResumeEntry ? point : null);
  const workPackageRecords: BuilderRecord[] = [...plan.kept];
  const completed = new Set(plan.completedPackages);
  let remaining = [...plan.remaining];

  if (options.reviseBriefPath) {
    // A revision never re-runs the stage's packages: their content exists, and a second run would create it twice.
    remaining = [];
    workPackageRecords.push(...(await reviseStage(ctx, stage, stageId, evidencePath, buildResourcesPath, options.reviseBriefPath)));
  }

  while (remaining.length > 0) {
    const next = nextGroup(remaining, completed);
    if (!next) {
      throw new Error(`Work packages of ${stageId} cannot proceed: a dependsOn cycle or an unmet dependency among ${remaining.map((wp) => wp.id).join(', ')}.`);
    }
    const batchIds = new Set(next.batch.map((wp) => wp.id));
    const batchSessions = sessions.filter((s) => batchIds.has(s.package.id) && !plan.keptSessionKeys.has(s.sessionKey));
    ctx.log.info(`Work package group '${next.group}': ${batchSessions.map((s) => s.sessionKey).join(', ')}`);
    const batchRecords = await runWorkPackageGroup(ctx, batchSessions, { stage, stageId, evidencePath, buildResourcesPath, resumeState: plan.resumeState });
    workPackageRecords.push(...batchRecords);
    const failures = batchRecords.filter((r) => r.outcome !== 'completed');
    if (failures.length > 0) {
      // Later groups assume this group's output exists; running them against a half-built workspace only spends budget.
      const reason = failures.map((r) => `${r.workPackageId}=${r.terminalStateClass}`).join(', ');
      const skipped = remaining.filter((wp) => !batchIds.has(wp.id)).map((wp) => wp.id);
      ctx.log.warn(`Work package group '${next.group}' of ${stageId} did not complete (${reason}); skipping the dependent groups (${skipped.join(', ')}).`);
      writeJournalEvent(ctx.runDir, 'interrupted', { stageId, data: { reason: `work packages did not complete: ${reason}`, skippedPackages: skipped } });
      break;
    }
    for (const wp of next.batch) completed.add(wp.id);
    remaining = remaining.filter((wp) => !batchIds.has(wp.id));
    // A code-owning package may have restarted the site; make sure it is up for the next group.
    await ctx.workspaceSide.site.startSite(ctx.workspacePath, { timeoutSeconds: 300 });
  }

  const failedPackages = workPackageRecords.filter((r) => r.outcome !== 'completed');
  const failedText = () => failedPackages.map((r) => `${r.workPackageId}=${r.terminalStateClass}`).join(', ');
  if (failedPackages.length > 0) {
    ctx.log.warn(`${failedPackages.length} work package(s) of ${stageId} did not complete: ${failedText()}. Gates still run, so the report says what was produced.`);
  }

  // ---------------------------------------------------------- gates + judges ---
  const { sequential, parallel } = splitGateOrder(stage.gates.order, ctx.packSet.gates);
  const minorGates = stage.gates.minor;
  let attemptNumber = 1;
  let fixAttempts = 0;
  let stageOutcome: 'green' | 'failed' = 'failed';
  let gateResults: GateResult[] = [];
  let judgeResults: JudgeRecord[] = [];

  for (;;) {
    // D-14: one pass runs every gate whose needed gates passed (cheapest first, then the read-only ones together), so
    // a fix pass sees the blockers of all of them, not only the first gate's.
    gateResults = await runGateSet(ctx, { gateIds: sequential, stageId, specPath, evidencePath, minorGates });
    if (parallel.length > 0) {
      gateResults.push(...(await runGateSet(ctx, { gateIds: parallel, stageId, specPath, evidencePath, minorGates, concurrent: true, earlier: gateResults })));
    }
    const gateBlocked = gateResults.some((r) => !gatePassed(r));

    judgeResults = [];
    if (!gateBlocked && !ctx.noJudge && failedPackages.length === 0) {
      const kinds = [...(stage.judge.static ? ['static' as const] : []), ...(stage.judge.runtime ? ['runtime' as const] : [])];
      for (const kind of kinds) {
        judgeResults.push(await runJudge(ctx, {
          stageId, specPath, stageInputPath, evidencePath, kind,
          model: stage.judge.model, effort: stage.judge.effort, maxBudgetUsd: stage.judge.budgetUsd, timeoutMinutes: stage.judge.timeoutMinutes,
          attempt: attemptNumber, previousTag: options.previousTag, criteriaHashPath,
        }));
      }
      for (const judge of judgeResults) ctx.spent.usd += Number(judge.costUsd ?? 0);
      if (judgeResults.length > 0) {
        await writeJsonFile(path.join(evidencePath, `judge-merged-${attemptNumber}.json`), mergeJudgeVerdicts(stageId, attemptNumber, judgeResults));
      }
    }

    let blockers = getBlockerFindings(gateResults, judgeResults);
    if (failedPackages.length > 0) {
      // No judge and no fix is spent on a build whose own packages did not finish (a permission wall or a budget cap
      // is not something a resumed fix session can talk its way out of).
      ctx.log.warn(`${stageId} cannot be green: ${failedPackages.length} work package(s) did not complete (${failedText()}).`);
      stageOutcome = 'failed';
      break;
    }
    if (blockers.length === 0) {
      stageOutcome = 'green';
      break;
    }
    const gateOnly = blockers.every((b) => !/judge/i.test(b.source));
    if (fixAttempts >= options.maxFixAttempts) {
      ctx.log.warn(`${stageId} still has ${blockers.length} blocker(s) and all ${options.maxFixAttempts} fix attempt(s) are used.`);
      stageOutcome = 'failed';
      break;
    }
    if (options.maxRunBudgetUsd > 0 && ctx.spent.usd >= options.maxRunBudgetUsd) {
      ctx.log.warn(`${stageId} has blockers but the run budget is spent; stopping.`);
      stageOutcome = 'failed';
      break;
    }

    fixAttempts++;
    attemptNumber++;
    blockers = getBlockerFindings(await copyGateLogToWorkspace(gateResults, ctx.workspacePath), judgeResults);
    const fixBriefPath = path.join(evidencePath, `FIX-BRIEF-${fixAttempts}.md`);
    const skippedGates = gateResults.filter(gateSkipped).map((r) => ({ gate: r.gate, because: r.skippedBecause ?? [] }));
    await setContent(fixBriefPath, getFixPrompt(blockers, stageId, fixAttempts, skippedGates));
    writeJournalEvent(ctx.runDir, 'fix', { stageId, data: { attempt: fixAttempts, blockerCount: blockers.length, gateOnly, brief: fixBriefPath } });

    // The last code-owning package is the session that knows the workspace best.
    const codeRecord = workPackageRecords.filter((r) => stage.workPackages.some((wp) => wp.id === psString(r.workPackageId) && wp.owns === 'code')).at(-1);
    const fixTimeouts = stage.timeouts.fixMinutes;
    const fractions = stage.budget.fixFractions.length > 0 ? stage.budget.fixFractions : [0.4, 0.3];
    const fixTimeout = fixTimeouts[Math.min(fixAttempts - 1, fixTimeouts.length - 1)];
    const fixBudget = roundHalfEven(stage.budget.maxUsd * fractions[Math.min(fixAttempts - 1, fractions.length - 1)], 2);
    // Fix 1 resumes the builder session; fix 2 starts fresh from the written brief, because a resumed context is
    // large and anchored to the approach that already failed. A stage whose earlier run already started a fix also
    // starts fresh: that conversation still holds the interrupted brief (eventsite 04 finished it instead).
    const earlierFix = hasStartedFix(ctx.runDir, stageId);
    const resumeSessionId = fixAttempts === 1 && !earlierFix && codeRecord?.sessionId ? codeRecord.sessionId : null;
    const runFix = (attempt: number, sessionId: string | null) => runBuilder(ctx, {
      stageId,
      workPackageId: `fix${fixAttempts}`,
      promptFile: fixBriefPath,
      evidencePath,
      buildResourcesPath,
      model: ctx.model ?? stage.builder.model,
      effort: ctx.effort ?? stage.builder.effort,
      maxBudgetUsd: fixBudget,
      timeoutMinutes: fixTimeout,
      idleTimeoutMinutes: ctx.idleTimeoutMinutes,
      attempt,
      resumeSessionId: sessionId,
    }).catch((error: unknown) => {
      ctx.log.warn(`Fix ${fixAttempts} of ${stageId} failed in the harness: ${(error as Error).message}`);
      return null;
    });
    let fixRecord = await runFix(fixAttempts, resumeSessionId);
    // A usage limit does not spend a fix attempt: wait for the reset and continue the same session (kentico 02 lost
    // its second fix to "You've hit your limit" five seconds in).
    for (let retry = 1; fixRecord?.terminalStateClass === 'rate-limit' && retry <= ctx.rateLimitRetries; retry++) {
      ctx.spent.usd += fixRecord.totalCostUsd ?? 0;
      workPackageRecords.push(fixRecord);
      const waitMinutes = retryWaitMinutes(ctx, retry, fixRecord.rateLimitResetsAtUnix);
      ctx.log.warn(`Fix ${fixAttempts} of ${stageId} hit a rate limit; waiting ${waitMinutes} min, then retry ${retry} of ${ctx.rateLimitRetries}.`);
      writeJournalEvent(ctx.runDir, 'wp-retry', { stageId, workPackageId: `fix${fixAttempts}`, data: { workPackageId: `fix${fixAttempts}`, reason: 'rate-limit', waitMinutes } });
      await ctx.sleep(ctx.dryRun ? 1000 : waitMinutes * 60_000);
      fixRecord = await runFix(fixAttempts + retry, fixRecord.sessionId || resumeSessionId);
    }
    if (fixRecord) {
      ctx.spent.usd += fixRecord.totalCostUsd ?? 0;
      workPackageRecords.push(fixRecord);
    }
    await ctx.workspaceSide.site.startSite(ctx.workspacePath, { timeoutSeconds: 300 });
  }

  // -------------------------------------------------------------- checkpoint ---
  let commit: string | null = null;
  let tag: string | null = null;
  if (stageOutcome === 'green') {
    const journaledBefore = getJournalEvents(ctx.runDir, { event: 'checkpoint', stageId }).length;
    const checkpoint = await ctx.workspaceSide.saveStageCheckpoint({
      workspacePath: ctx.workspacePath,
      runDir: ctx.runDir,
      stageId,
      stageNumber,
      message: `stage ${stageNumber}: ${stageId}`,
      tag: `stage-${stageNumber}-green`,
      licenseFile: ctx.licenseFile,
    });
    // The POC's checkpoint threw; the run then stops as a harness error.
    if (checkpoint.outcome !== 'green') throw new Error(checkpoint.failureReason ?? `The checkpoint of ${stageId} failed.`);
    if (getJournalEvents(ctx.runDir, { event: 'checkpoint', stageId }).length === journaledBefore) {
      // The workspace side left the journal to the pipeline (see contracts.ts).
      writeJournalEvent(ctx.runDir, 'checkpoint', {
        stageId,
        data: { stageId, stageNumber, commit: checkpoint.commit, tag: checkpoint.tag, backupPath: checkpoint.backupPath, checkpointAt: roundTripTimestamp() },
      });
    }
    commit = checkpoint.commit;
    tag = checkpoint.tag;
  }

  const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
  // Every attempt of a package, retries included (D-29).
  const allAttemptsCost = (r: BuilderRecord) => Number(r.totalCostUsd ?? 0) + Number(r.earlierAttemptsCostUsd ?? 0);
  const stageRecord: StageRecord = {
    id: stageId,
    outcome: stageOutcome,
    workPackages: workPackageRecords.map((r) => ({
      id: record(r, 'workPackageId'),
      sessionId: record(r, 'sessionId'),
      outcome: record(r, 'outcome'),
      terminalStateClass: record(r, 'terminalStateClass'),
      seconds: record(r, 'wallClockSeconds'),
      costUsd: r.earlierAttemptsCostUsd ? roundHalfEven(allAttemptsCost(r), 4) : record(r, 'totalCostUsd'),
      usage: record(r, 'usage'),
    })),
    gateResults: gateResults.filter(Boolean).map((g) => ({
      gate: getPropertyValue(g, 'gate'),
      passed: getPropertyValue(g, 'passed'),
      // An advisory gate always passes; the report must not read that as evidence.
      minor: psTruthy(getPropertyValue(g, 'minor', false)),
      findingCount: gateFindings(g).length,
      blockerCount: gateBlockerCount(g),
      // D-14: a gate that did not run because a gate it needs did not pass.
      ...(gateSkipped(g) ? { skipped: true, skippedBecause: getPropertyValue(g, 'skippedBecause', []) } : {}),
    })),
    judges: judgeResults.map(toJudgeSummary),
    fixAttempts,
    builderSeconds: roundHalfEven(sum(workPackageRecords.map((r) => Number(r.wallClockSeconds ?? 0))), 1),
    stageSeconds: roundHalfEven((performance.now() - started) / 1000, 1),
    costUsd: roundHalfEven(sum(workPackageRecords.map(allAttemptsCost)), 4),
    commit,
    tag,
    evidencePath,
    resultText: getTruncatedText(workPackageRecords.map((r) => `[${psString(r.workPackageId)}] ${psString(r.resultText ?? '')}`).join('\n\n'), 2000),
  };
  await writeJsonFile(path.join(evidencePath, STAGE_RECORD_FILE), stageRecord);
  writeJournalEvent(ctx.runDir, 'stage-end', {
    stageId,
    data: { outcome: stageOutcome, fixAttempts, costUsd: stageRecord.costUsd, commit, tag },
  });
  ctx.log.info(`Stage ${stageId}: ${stageOutcome} (fixes ${fixAttempts}, ${stageRecord.costUsd} USD, ${stageRecord.stageSeconds}s)`);
  return { record: stageRecord, greenTag: stageOutcome === 'green' ? `stage-${stageNumber}-green` : null };
}

/** A revision of a green stage: one builder pass on the owner's brief, continued once if it was interrupted. */
async function reviseStage(
  ctx: PipelineContext,
  stage: PlannedStage,
  stageId: string,
  evidencePath: string,
  buildResourcesPath: string,
  reviseBriefPath: string,
): Promise<BuilderRecord[]> {
  const briefPath = path.join(evidencePath, 'REVISION-BRIEF.md');
  await writeFile(briefPath, `${getRevisionPrompt(stageId, (await readFile(reviseBriefPath, 'utf8')).replace(/^﻿/, ''))}${EOL}`, 'utf8');
  writeJournalEvent(ctx.runDir, 'revise', { stageId, data: { brief: briefPath } });
  const base = {
    stageId,
    workPackageId: 'revise',
    evidencePath,
    buildResourcesPath,
    model: ctx.model ?? stage.builder.model,
    effort: ctx.effort ?? stage.builder.effort,
    maxBudgetUsd: roundHalfEven(stage.budget.maxUsd * 0.5, 2),
    timeoutMinutes: 90,
    idleTimeoutMinutes: ctx.idleTimeoutMinutes,
  };
  const run = (options: { promptFile: string; attempt: number; resumeSessionId?: string | null }) =>
    runBuilder(ctx, { ...base, ...options }).catch((error: unknown) => {
      ctx.log.warn(`The revision of ${stageId} failed in the harness: ${(error as Error).message}`);
      return null;
    });
  let revision = await run({ promptFile: briefPath, attempt: 1 });
  const interruption = revision ? revision.terminalStateClass : '';
  if (revision && ['timeout', 'idle-timeout', 'rate-limit', 'api-error'].includes(interruption)) {
    // councilsite 02: a large revision used its whole window, and the timed-out package alone failed the stage.
    ctx.spent.usd += revision.totalCostUsd ?? 0;
    const continuation = path.join(evidencePath, 'REVISION-BRIEF-continue.md');
    const note = `Your previous session on this revision was stopped (${interruption}), not because anything was wrong. Everything you wrote is still in the workspace. Re-read its state (git status, the running site) and finish the remaining work of the brief below without redoing what is done.`;
    await writeFile(continuation, `${[note, '', (await readFile(briefPath, 'utf8'))].join('\n')}${EOL}`, 'utf8');
    ctx.log.warn(`The revision of ${stageId} ended with ${interruption}; continuing its session once.`);
    writeJournalEvent(ctx.runDir, 'wp-retry', { stageId, data: { workPackageId: 'revise', attempt: 2, reason: interruption } });
    revision = await run({ promptFile: continuation, attempt: 2, resumeSessionId: revision.sessionId });
  }
  const records: BuilderRecord[] = [];
  if (revision) {
    ctx.spent.usd += revision.totalCostUsd ?? 0;
    records.push(revision);
  }
  await ctx.workspaceSide.site.startSite(ctx.workspacePath, { timeoutSeconds: 300 });
  return records;
}
