// What earlier invocations of a run did, for a resume: the stages they took green and the money they spent. A resume
// skips a stage its journal records green, and before this the result and the report then left that stage out and
// counted only the resume's own spend, so the run cap ignored everything spent before it.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import type { JournalRecord } from '../core/journal.ts';
import type { StageRecord } from './stage.ts';

/** Written beside a stage's evidence when it ends, so a later invocation can report it as it was. */
export const STAGE_RECORD_FILE = 'stage-record.json';

const asNumber = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : Number(value) || 0);

/**
 * The model spend the journal records: every builder or fix session (wp-end) and every judge. A stage's own cost
 * leaves its judges out, so summing stage-end would undercount. A session cut off before its wp-end (a killed run)
 * recorded no cost and can't be counted.
 */
export function journalSpentUsd(records: readonly JournalRecord[]): number {
  let usd = 0;
  for (const record of records) {
    if (record.event === 'wp-end' || record.event === 'judge') usd += asNumber(record.costUsd);
  }
  return usd;
}

/**
 * The record of a stage an earlier invocation took green: the one it wrote beside its evidence, or, for a run from
 * before that file existed, what its journal says (outcome, fixes, cost, commit, and each gate's last result).
 */
export function earlierStageRecord(runDir: string, stageId: string, records: readonly JournalRecord[]): StageRecord {
  const evidencePath = path.join(runDir, 'evidence', stageId);
  const file = path.join(evidencePath, STAGE_RECORD_FILE);
  if (existsSync(file)) {
    try {
      return { ...(JSON.parse(readFileSync(file, 'utf8').replace(/^﻿/, '')) as StageRecord), earlier: true };
    } catch {
      // Fall through to the journal.
    }
  }
  const ofStage = records.filter((record) => record.stageId === stageId);
  const end = [...ofStage].reverse().find((record) => record.event === 'stage-end');
  const lastStart = ofStage.map((record) => record.event).lastIndexOf('stage-start');
  const attempt = lastStart < 0 ? ofStage : ofStage.slice(lastStart);
  const gates = new Map<string, boolean>();
  for (const record of attempt) {
    if (record.event === 'gate' && typeof record.gate === 'string') gates.set(record.gate, record.passed === true);
  }
  const seconds = (from?: JournalRecord, to?: JournalRecord) =>
    (from && to ? Math.max(0, (Date.parse(String(to.at)) - Date.parse(String(from.at))) / 1000) : 0);
  // The gate files hold every gate the stage ran last, including the runtime ones (design, e2e) the journal may not.
  const gatesDir = path.join(evidencePath, 'gates');
  if (existsSync(gatesDir)) {
    for (const name of readdirSync(gatesDir).filter((file) => /^gate-.+\.json$/.test(file)).sort()) {
      try {
        const gate = JSON.parse(readFileSync(path.join(gatesDir, name), 'utf8').replace(/^﻿/, '')) as { gate?: unknown; passed?: unknown };
        if (typeof gate.gate === 'string') gates.set(gate.gate, gate.passed === true);
      } catch {
        // An unreadable gate file leaves what the journal said.
      }
    }
  }
  return {
    id: stageId,
    outcome: 'green',
    gateResults: [...gates].map(([gate, passed]) => ({ gate, passed })),
    fixAttempts: asNumber(end?.fixAttempts),
    stageSeconds: Math.round(seconds(attempt[0], end) * 10) / 10,
    costUsd: asNumber(end?.costUsd),
    commit: typeof end?.commit === 'string' ? end.commit : null,
    tag: typeof end?.tag === 'string' ? end.tag : null,
    evidencePath,
    earlier: true,
  };
}
