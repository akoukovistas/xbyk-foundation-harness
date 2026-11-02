// The run journal (runs/<runId>/run-journal.jsonl): one JSON object per line, appended as the run goes, read back by
// resume, the report and the timing tools. Port of the POC's journal.psm1.
//
// The POC journaled from concurrent pwsh processes (one per work package) and serialised appends with a named mutex,
// after a per-process mutex name lost 02.2's wp-start on 2026-09-12. Here the orchestrator is the only writer, so a
// line is one appendFileSync call on an O_APPEND handle: the kernel puts each write at the current end of file and
// a line is never interleaved with another, even if a second process appends to the same journal.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

export const JOURNAL_EVENTS = [
  'run-start',
  'run-end',
  'stage-start',
  'stage-end',
  'wp-start',
  'wp-end',
  'gate',
  'judge',
  'revise',
  'fix',
  'checkpoint',
  'downgrade',
  'interrupted',
  'wp-retry',
  'wp-skip',
  'xperience-update',
] as const;

export type JournalEventType = (typeof JOURNAL_EVENTS)[number];

/** A journal line: the five fixed keys in this order, then the payload keys in insertion order. */
export interface JournalRecord {
  at: string;
  event: JournalEventType;
  stageId: string;
  workPackageId: string;
  processId: number;
  [key: string]: unknown;
}

export interface JournalEventInput {
  stageId?: string;
  workPackageId?: string;
  /** Payload merged after the fixed keys; a payload key of the same name replaces the value in place. */
  data?: Record<string, unknown>;
}

/** .NET's round-trip ('o') format, which every POC journal and heartbeat line carries: 7 fractional digits, +00:00. */
export function roundTripTimestamp(date: Date = new Date()): string {
  return date.toISOString().replace(/Z$/, '0000+00:00');
}

export function getJournalPath(runPath: string): string {
  return path.join(runPath, 'run-journal.jsonl');
}

/** Appends one line in a single write; the parent folder is created on first use. */
export function addJournalLine(journalPath: string, line: string): void {
  mkdirSync(path.dirname(journalPath), { recursive: true });
  appendFileSync(journalPath, `${line}\n`, { encoding: 'utf8', flag: 'a' });
}

/** Write-JournalEvent: appends one event and returns the record as written. */
export function writeJournalEvent(runPath: string, event: JournalEventType, input: JournalEventInput = {}): JournalRecord {
  if (!JOURNAL_EVENTS.includes(event)) throw new Error(`unknown journal event '${event}'`);
  // An absent stage or package is written as "", as PowerShell's [string] parameters did, so readers see one shape.
  const record: JournalRecord = {
    at: roundTripTimestamp(),
    event,
    stageId: input.stageId ?? '',
    workPackageId: input.workPackageId ?? '',
    processId: process.pid,
    ...input.data,
  };
  addJournalLine(getJournalPath(runPath), JSON.stringify(record));
  return record;
}

export interface JournalFilter {
  /** Keep only these event types. */
  event?: string | readonly string[];
  stageId?: string;
  /** Called for each line that is not JSON; the POC wrote a warning and skipped it. */
  onUnparsable?: (line: string, error: unknown) => void;
}

/** Get-JournalEvent: the journal's records in order, optionally filtered; [] when the run has no journal. */
export function getJournalEvents(runPath: string, filter: JournalFilter = {}): JournalRecord[] {
  const journalPath = getJournalPath(runPath);
  if (!existsSync(journalPath)) return [];
  const records: JournalRecord[] = [];
  for (const line of readFileSync(journalPath, 'utf8').replace(/^﻿/, '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      records.push(JSON.parse(line) as JournalRecord);
    } catch (error) {
      (filter.onUnparsable ?? ((_, e) => process.emitWarning(`Skipping an unparsable journal line: ${String(e)}`)))(line, error);
    }
  }
  const events = filter.event === undefined ? undefined : typeof filter.event === 'string' ? [filter.event] : filter.event;
  return records.filter(
    (r) => (!events || events.length === 0 || events.includes(r.event)) && (!filter.stageId || r.stageId === filter.stageId),
  );
}
