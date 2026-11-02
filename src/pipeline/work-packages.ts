// The work packages of a stage: the sessions a package fans out into, a group run concurrently (async tasks in this
// one process, so the journal keeps a single writer), retries after a rate limit, an API error, a timeout or a lost
// resume, and what a resumed run keeps or continues. Port of Get-WorkPackageSession, New-ContinuationPrompt,
// Resolve-LostResume, Invoke-WorkPackageGroup and the resume half of the work-package loop in
// scripts/Invoke-StagePipeline.ps1.
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { getRecordedTerminalState } from '../claude/classify.ts';
import { isFile } from '../claude/result.ts';
import { writeJournalEvent } from '../core/journal.ts';
import { getPropertyValue, psArray, psString } from '../core/json.ts';
import type { ResumePoint, WorkPackageEnd } from '../core/resume.ts';
import type { PlannedStage, WorkPackage } from '../packs/types.ts';
import { splitPageShard } from '../template/shards.ts';
import { runBuilder, type BuilderRecord } from './builder.ts';
import type { PipelineContext } from './context.ts';

/** One session a work package expands into. */
export interface WorkPackageSession {
  /** The id the session journals under: the package id, `<id>-<culture>` or `<id>-<n>`. */
  sessionKey: string;
  package: WorkPackage;
  language: string | null;
  languageDisplay: string | null;
  budgetUsd: number;
  pageShard?: unknown[];
  pageShardLabel?: string;
}

/**
 * Get-WorkPackageSession: one session, one per non-primary language (perLanguage; the variants are disjoint rows),
 * or one per page shard (pageShards). A perLanguage package on a spec with no language beyond the primary has no
 * session at all: the POC ran it once with the primary language as its target (Kentico/xbyk-foundation-poc#23, Districtsite
 * 06.2a-c: three "translate to en-US" sessions that could only copy Xperience's own English, D-28).
 */
export function getWorkPackageSessions(wp: WorkPackage, stage: PlannedStage, spec: unknown, warn: (message: string) => void = () => {}): WorkPackageSession[] {
  const base = { package: wp, language: null, languageDisplay: null, budgetUsd: wp.budgetUsd };
  if (wp.fanOut?.kind === 'pageShards' && wp.fanOut.count > 1 && spec) {
    const shards = splitPageShard(spec, wp.fanOut.count);
    return shards.map((shard, index) => ({ ...base, sessionKey: `${wp.id}-${index + 1}`, pageShard: shard, pageShardLabel: `${index + 1} of ${shards.length}` }));
  }
  if (wp.fanOut?.kind !== 'perLanguage') return [{ ...base, sessionKey: wp.id }];

  const primary = psString(getPropertyValue(spec, 'primaryLanguage'));
  const languages = psArray(getPropertyValue(spec, 'languages', [])).filter((l) => psString(getPropertyValue(l, 'culture')) !== primary);
  if (languages.length === 0) {
    warn(`Work package ${wp.id} is PerLanguage but the spec declares no language beyond ${primary}; skipped.`);
    return [];
  }
  const budgetUsd = stage.budget.perLanguageUsd ?? wp.budgetUsd;
  return languages.map((language) => {
    const culture = psString(getPropertyValue(language, 'culture'));
    return { ...base, sessionKey: `${wp.id}-${culture}`, language: culture, languageDisplay: psString(getPropertyValue(language, 'displayName', culture)), budgetUsd };
  });
}

/** Why a session is continued rather than started fresh. */
export type ContinuationReason = 'timeout' | 'interrupted' | string;

/** A session an earlier run left unfinished: continued (sessionId) or restarted on the same workspace (''). */
export interface ResumeState {
  sessionId: string;
  attempt: number;
  reason: ContinuationReason;
}

/**
 * New-ContinuationPrompt: writes prompt-<key>-retry<attempt>.md - why the previous session stopped, then the original
 * brief - and returns its path.
 */
/**
 * How long to wait before retrying a session that hit a rate limit or an API error: the next backoff step, or until
 * the usage limit resets when the session was told when that is. Retrying before the reset only spends the retries
 * (agencysite 02.5 spent two of three); judges and fix passes wait the same way (kentico 02 lost both fixes to a limit).
 */
export function retryWaitMinutes(ctx: Pick<PipelineContext, 'rateLimitBackoffMinutes'>, attempt: number, resetsAtUnix?: number): number {
  const backoffs = ctx.rateLimitBackoffMinutes;
  const backoff = backoffs[Math.min(Math.max(attempt, 1) - 1, backoffs.length - 1)];
  const resetsAt = Number(resetsAtUnix ?? 0);
  if (resetsAt <= 0) return backoff;
  return Math.max(backoff, Math.ceil((resetsAt * 1000 - Date.now()) / 60_000) + 2);
}

export async function newContinuationPrompt(evidencePath: string, sessionKey: string, attempt: number, reason: ContinuationReason): Promise<string> {
  const original = path.join(evidencePath, `prompt-${sessionKey}.md`);
  const continuation = path.join(evidencePath, `prompt-${sessionKey}-retry${attempt}.md`);
  const note = reason === 'timeout'
    ? 'Your previous session on this work package reached its time window and was stopped, not because anything was wrong. '
      + 'Everything you wrote is still in the workspace. Re-read its state (git status, your docs, the running site) and finish '
      + 'the remaining work of the brief below without redoing what is done. This is a fresh time window; verification is the finish line.'
    : reason === 'idle-timeout'
      ? 'Your previous session on this work package went silent and was stopped (the build machine may have slept or lost its '
        + 'connection), not because anything was wrong. Everything you wrote is still in the workspace, and any content you created is '
        + 'still in the database: check before creating anything again. Re-read its state (git status, your docs, the running site) and '
        + 'finish the remaining work of the brief below without redoing what is done. Verification is the finish line.'
      : reason === 'interrupted'
      ? 'Your previous session on this work package was cut off when the build machine stopped, not because anything was wrong. '
        + 'Everything you wrote is still in the workspace, and any content you created is still in the database: check before creating '
        + 'anything again. Re-read its state (git status, your docs, the running site) and finish the remaining work of the brief below '
        + 'without redoing what is done. Verification is the finish line.'
      : 'Your previous session on this work package was interrupted by an API rate limit or error. '
        + 'Re-read the current state of the workspace before changing anything, then continue the work package to completion.';
  const brief = (await readFile(original, 'utf8')).replace(/^﻿/, '');
  await writeFile(continuation, `${[note, 'The original brief follows.', '', brief].join('\n')}\n`, 'utf8');
  return continuation;
}

/** Resolve-LostResume: a run the CLI refused because the session to resume does not exist is retried fresh. */
export async function resolveLostResume(record: BuilderRecord): Promise<BuilderRecord> {
  if (record.terminalStateClass !== 'unknown') return record;
  const stderrText = record.stderrFile && isFile(record.stderrFile) ? (await readFile(record.stderrFile, 'utf8')).replace(/^﻿/, '') : '';
  if (/No conversation found with session ID/i.test(`${stderrText}\n${record.resultText ?? ''}`)) {
    return { ...record, terminalStateClass: 'resume-lost', outcome: 'resume-lost' };
  }
  return record;
}

// A timeout is resumable too: the session's work is in the workspace, and a fresh window finishes it. So is a session
// that went silent: under Windows Modern Standby the harness keeps polling (throttled, so no sleep gap shows) while the
// session loses its network, and on wake the idle deadline has passed (Kentico/xbyk-foundation-poc#14, Countysite 02.2/02.3).
const RETRYABLE = ['rate-limit', 'api-error', 'timeout', 'idle-timeout', 'resume-lost'];

export interface GroupOptions {
  stage: PlannedStage;
  stageId: string;
  evidencePath: string;
  buildResourcesPath: string;
  /** Sessions an earlier run left unfinished, by session key. */
  resumeState?: Map<string, ResumeState>;
}

/**
 * Invoke-WorkPackageGroup: the group's sessions start together, each with its own session, budget, timeout and
 * evidence. A session that ends retryable is retried after a backoff, resuming its own session; retries run one
 * package after the other, in start order, because a rate limit is a signal to slow down, not to fan out.
 */
export async function runWorkPackageGroup(ctx: PipelineContext, sessions: readonly WorkPackageSession[], options: GroupOptions): Promise<BuilderRecord[]> {
  const build = (session: WorkPackageSession, promptFile: string, attempt: number, resumeSessionId: string) =>
    runBuilder(ctx, {
      stageId: options.stageId,
      workPackageId: session.sessionKey,
      promptFile,
      evidencePath: options.evidencePath,
      buildResourcesPath: options.buildResourcesPath,
      model: ctx.model ?? options.stage.builder.model,
      effort: ctx.effort ?? options.stage.builder.effort,
      maxBudgetUsd: session.budgetUsd,
      timeoutMinutes: session.package.timeoutMinutes,
      idleTimeoutMinutes: ctx.idleTimeoutMinutes,
      attempt,
      resumeSessionId: resumeSessionId || null,
    }).catch((error: unknown): BuilderRecord => {
      // The POC's child process left no result record; this is the same synthetic record.
      const resultPath = path.join(options.evidencePath, `builder-${session.sessionKey}-${attempt}.result.json`);
      ctx.log.warn(`Work package ${session.sessionKey} attempt ${attempt} failed in the harness: ${(error as Error).message}`);
      return {
        stageId: options.stageId, workPackageId: session.sessionKey, outcome: 'no-result', terminalStateClass: 'unknown',
        totalCostUsd: 0, wallClockSeconds: 0, sessionId: null, attempt,
        resultText: `The work package left no result record at ${resultPath} (${(error as Error).message}).`,
      };
    });

  const started: { session: WorkPackageSession; attempt: number; run: Promise<BuilderRecord> }[] = [];
  for (const session of sessions) {
    let promptFile = path.join(options.evidencePath, `prompt-${session.sessionKey}.md`);
    let attempt = 1;
    let resumeSessionId = '';
    const state = options.resumeState?.get(session.sessionKey);
    if (state) {
      attempt = state.attempt + 1;
      resumeSessionId = state.sessionId;
      promptFile = await newContinuationPrompt(options.evidencePath, session.sessionKey, attempt, state.reason);
      const how = resumeSessionId ? `continuing session ${resumeSessionId}` : 'starting a fresh session on the same workspace';
      ctx.log.info(`Work package ${session.sessionKey}: ${how} after the earlier run ended as ${state.reason}; attempt ${attempt}`);
    }
    started.push({ session, attempt, run: build(session, promptFile, attempt, resumeSessionId) });
  }

  const records: BuilderRecord[] = [];
  for (const entry of started) {
    let attempt = entry.attempt;
    let retries = 0;
    let earlierAttemptsCostUsd = 0;
    let record = await entry.run;
    ctx.spent.usd += record.totalCostUsd ?? 0;
    record = await resolveLostResume(record);

    while (RETRYABLE.includes(record.terminalStateClass) && retries < ctx.rateLimitRetries) {
      retries++;
      const reason = record.terminalStateClass;
      const backoffMinutes = reason === 'timeout' || reason === 'idle-timeout' || reason === 'resume-lost' ? 0 : retryWaitMinutes(ctx, attempt, record.rateLimitResetsAtUnix);
      // A conversation the CLI cannot find is not worth asking for twice; the next attempt starts fresh.
      const sessionId = reason === 'resume-lost' ? '' : (record.sessionId ?? '');
      ctx.log.warn(`Work package ${entry.session.sessionKey} ended with ${reason}; waiting ${backoffMinutes} min, then retry ${retries} of ${ctx.rateLimitRetries}${sessionId ? ` (resuming session ${sessionId})` : ''}.`);
      writeJournalEvent(ctx.runDir, 'wp-retry', {
        stageId: options.stageId,
        workPackageId: entry.session.sessionKey,
        data: { workPackageId: entry.session.sessionKey, attempt: attempt + 1, reason, backoffMinutes, resumeSessionId: sessionId },
      });
      await ctx.sleep(ctx.dryRun ? 1000 : backoffMinutes * 60_000);
      attempt++;
      const retryPrompt = await newContinuationPrompt(options.evidencePath, entry.session.sessionKey, attempt, reason);
      earlierAttemptsCostUsd += record.totalCostUsd ?? 0;
      record = await build(entry.session, retryPrompt, attempt, sessionId);
      ctx.spent.usd += record.totalCostUsd ?? 0;
      record = await resolveLostResume(record);
    }
    // The stage's cost counts every attempt, not only the one that finished (Kentico/xbyk-foundation-poc#9 item 4).
    records.push(earlierAttemptsCostUsd > 0 ? { ...record, earlierAttemptsCostUsd } : record);
  }
  return records;
}

/** A completed session kept from an earlier run of this workspace. */
function keptRecord(sessionKey: string, end: WorkPackageEnd): BuilderRecord {
  return {
    stageId: '',
    workPackageId: sessionKey,
    outcome: 'completed',
    terminalStateClass: 'completed',
    sessionId: end.sessionId,
    attempt: end.attempt,
    totalCostUsd: end.costUsd,
    wallClockSeconds: end.seconds,
    keptFromEarlierRun: true,
    resultText: `Completed in an earlier run of this workspace (session ${end.sessionId}); see its result record.`,
  };
}

export interface ResumePlan {
  /** Records of sessions kept from the earlier run. */
  kept: BuilderRecord[];
  keptSessionKeys: Set<string>;
  /** Packages every session of which was kept. */
  completedPackages: Set<string>;
  /** Packages with no session to run (also in completedPackages, so their dependents proceed). */
  skippedPackages: string[];
  /** Packages still to run, in stage order. */
  remaining: WorkPackage[];
  resumeState: Map<string, ResumeState>;
}

/**
 * Which sessions a (resumed) stage keeps, continues or runs. A completed session is kept by its own key (re-running it
 * would create its content twice); an interrupted one is continued in its own session; one that ended in a timeout,
 * a rate limit or an API error is continued, and an unknown end or a lost resume is restarted on the same workspace.
 */
export async function planWorkPackages(
  ctx: PipelineContext,
  stage: PlannedStage,
  stageId: string,
  sessions: readonly WorkPackageSession[],
  resumePoint: ResumePoint | null,
): Promise<ResumePlan> {
  const plan: ResumePlan = { kept: [], keptSessionKeys: new Set(), completedPackages: new Set(), skippedPackages: [], remaining: [], resumeState: new Map() };
  for (const wp of stage.workPackages) {
    // A package is one session, or one per language (portalsite: 03.2 journals as 03.2-en-US).
    const packageSessions = sessions.filter((s) => s.package.id === wp.id);
    if (packageSessions.length === 0) {
      // Nothing to run (a perLanguage package on a single-language spec); its dependents treat it as done.
      ctx.log.info(`Work package ${wp.id} has no session to run (no language beyond the primary); skipped.`);
      writeJournalEvent(ctx.runDir, 'wp-skip', { stageId, workPackageId: wp.id, data: { workPackageId: wp.id, reason: 'no language beyond the primary' } });
      plan.skippedPackages.push(wp.id);
      plan.completedPackages.add(wp.id);
      continue;
    }
    let keptHere = 0;
    for (const session of packageSessions) {
      const key = session.sessionKey;
      const interrupted = resumePoint?.interruptedWorkPackages[`${stageId}/${key}`];
      if (interrupted && interrupted.sessionId) {
        // Restarting it fresh would discard the session's context and could create its content twice.
        plan.resumeState.set(key, { sessionId: interrupted.sessionId, attempt: interrupted.attempt, reason: 'interrupted' });
        continue;
      }
      let lastEnd = resumePoint ? resumePoint.lastWorkPackageEnd[`${stageId}/${key}`] : undefined;
      if (resumePoint && !lastEnd) {
        // A workspace built before compose was sharded journals the whole package under its own id ('02.4');
        // completedBy names the package a new one replaces ('02.5' replaces the old single compose session).
        const replaced = (wp.completedBy ?? []).filter((id) => stage.workPackages.some((other) => other.id === id && other.fanOut?.kind === 'pageShards' && other.fanOut.count > 1));
        const legacyKeys = [...(key !== wp.id ? [wp.id] : []), ...replaced];
        for (const legacyKey of legacyKeys) {
          const legacyEnd = resumePoint.lastWorkPackageEnd[`${stageId}/${legacyKey}`];
          if (legacyEnd && legacyEnd.outcome === 'completed') {
            lastEnd = legacyEnd;
            break;
          }
        }
      }
      if (lastEnd && lastEnd.terminalStateClass !== 'completed' && lastEnd.resultFile) {
        // The label may come from an older classifier; the kept evidence is re-read so a done session is not run twice.
        const recorded = await getRecordedTerminalState(lastEnd.resultFile, { warn: ctx.log.warn }).catch(() => null);
        if (recorded && recorded !== lastEnd.terminalStateClass) {
          ctx.log.info(`Work package ${key} was recorded as ${lastEnd.terminalStateClass}; its evidence now reads as ${recorded}.`);
          lastEnd = { ...lastEnd, terminalStateClass: recorded, outcome: recorded };
        }
      }
      if (lastEnd && lastEnd.outcome === 'completed') {
        ctx.log.info(`Work package ${key} completed in the earlier run (session ${lastEnd.sessionId}); kept.`);
        plan.keptSessionKeys.add(key);
        keptHere++;
        plan.kept.push(keptRecord(key, lastEnd));
        continue;
      }
      if (lastEnd && ['timeout', 'idle-timeout', 'rate-limit', 'api-error', 'unknown', 'resume-lost'].includes(lastEnd.terminalStateClass)) {
        // A session the CLI could not find, or an end nobody classified, is not worth asking for again: start fresh.
        const continueSession = ['unknown', 'resume-lost'].includes(lastEnd.terminalStateClass) ? '' : lastEnd.sessionId;
        plan.resumeState.set(key, { sessionId: continueSession, attempt: lastEnd.attempt, reason: lastEnd.terminalStateClass });
      }
    }
    if (packageSessions.length > 0 && keptHere === packageSessions.length) {
      plan.completedPackages.add(wp.id);
      continue;
    }
    plan.remaining.push(wp);
  }
  return plan;
}

/** The packages whose dependencies are all complete; the next group is the first ready package's group. */
export function nextGroup(remaining: readonly WorkPackage[], completed: ReadonlySet<string>): { group: string; batch: WorkPackage[] } | null {
  const ready = remaining.filter((wp) => wp.dependsOn.every((dep) => completed.has(dep)));
  if (ready.length === 0) return null;
  const group = ready[0].group;
  return { group, batch: ready.filter((wp) => wp.group === group) };
}
