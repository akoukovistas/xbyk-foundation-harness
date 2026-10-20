// What a resumed run may skip and what it must re-enter, computed from the journal alone. Port of the POC's
// Get-ResumePoint with the same rules: a stage with a matched start and green end is done, an unmatched start is in
// progress, a wp-start with no wp-end after it is a session the harness died under.
import { getJournalEvents, type JournalRecord } from './journal.ts';

export interface InterruptedWorkPackage {
  sessionId: string;
  attempt: number;
}

export interface WorkPackageEnd {
  outcome: string;
  /** Falls back to the outcome when the line has none. */
  terminalStateClass: string;
  sessionId: string;
  attempt: number;
  costUsd: number;
  seconds: number;
  resultFile: string;
}

export interface ResumePoint {
  completedStageIds: string[];
  failedStageIds: string[];
  /** Started and neither green nor failed since: what a resume re-enters. */
  inProgressStageIds: string[];
  /** `<stageId>/<workPackageId>` whose last wp-end was `completed`. */
  completedWorkPackages: string[];
  /** Last wp-end per `<stageId>/<workPackageId>`, so a resume can continue a timed-out session. */
  lastWorkPackageEnd: Record<string, WorkPackageEnd>;
  /** A wp-start with no wp-end after it (koukovistas 02.2/02.3, a reboot), keyed `<stageId>/<workPackageId>`. */
  interruptedWorkPackages: Record<string, InterruptedWorkPackage>;
  lastEvent: JournalRecord | null;
  journalEntryCount: number;
}

// PowerShell's [string] cast: null becomes "".
const asString = (value: unknown): string => (value === null || value === undefined ? '' : String(value));

// PowerShell's [int] cast rounds half to even; the default applies only when the key is absent or null.
function asInt(value: unknown, fallback: number): number {
  const n = value === null || value === undefined || value === '' ? fallback : Number(value);
  if (!Number.isFinite(n)) return fallback;
  const floor = Math.floor(n);
  const diff = n - floor;
  if (diff !== 0.5) return Math.round(n);
  return floor % 2 === 0 ? floor : floor + 1;
}

function asNumber(value: unknown, fallback: number): number {
  const n = value === null || value === undefined || value === '' ? fallback : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

const remove = (list: string[], item: string) => {
  const index = list.indexOf(item);
  if (index >= 0) list.splice(index, 1);
};
const addOnce = (list: string[], item: string) => {
  if (!list.includes(item)) list.push(item);
};

/** Get-ResumePoint over the records of a run's journal. */
export function computeResumePoint(records: readonly JournalRecord[]): ResumePoint {
  const completed: string[] = [];
  const failed: string[] = [];
  const started: string[] = [];
  const completedWorkPackages: string[] = [];
  const lastWorkPackageEnd: Record<string, WorkPackageEnd> = {};
  const interruptedWorkPackages: Record<string, InterruptedWorkPackage> = {};

  for (const record of records) {
    const stageId = asString(record.stageId);
    const workPackageId = asString(record.workPackageId);
    const outcome = asString(record.outcome);
    const key = `${stageId}/${workPackageId}`;
    switch (asString(record.event)) {
      case 'stage-start':
        if (!stageId) break;
        addOnce(started, stageId);
        // A green stage started again (a revision) is in progress until it ends again.
        remove(completed, stageId);
        remove(failed, stageId);
        break;
      case 'stage-end':
        if (!stageId) break;
        if (outcome === 'green') {
          addOnce(completed, stageId);
          remove(failed, stageId);
        } else addOnce(failed, stageId);
        break;
      case 'wp-start':
        if (!workPackageId) break;
        interruptedWorkPackages[key] = { sessionId: asString(record.sessionId), attempt: asInt(record.attempt, 1) };
        break;
      case 'wp-end':
        if (!workPackageId) break;
        delete interruptedWorkPackages[key];
        lastWorkPackageEnd[key] = {
          outcome,
          terminalStateClass: asString(record.terminalStateClass ?? outcome),
          sessionId: asString(record.sessionId),
          attempt: asInt(record.attempt, 1),
          costUsd: asNumber(record.costUsd, 0),
          seconds: asNumber(record.seconds, 0),
          resultFile: asString(record.resultFile),
        };
        if (outcome === 'completed') addOnce(completedWorkPackages, key);
        else remove(completedWorkPackages, key);
        break;
    }
  }

  return {
    completedStageIds: completed,
    failedStageIds: failed,
    inProgressStageIds: started.filter((id) => !completed.includes(id) && !failed.includes(id)),
    completedWorkPackages,
    lastWorkPackageEnd,
    interruptedWorkPackages,
    lastEvent: records.at(-1) ?? null,
    journalEntryCount: records.length,
  };
}

export function getResumePoint(runPath: string): ResumePoint {
  return computeResumePoint(getJournalEvents(runPath));
}
